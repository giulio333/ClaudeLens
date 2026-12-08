// The ~/.claude watchers: a change becomes a `data:changed` for the renderer.

import { join } from 'path';

import { scopesForPath, type DataScope } from './modules/data-change-scope';
import {
  discoverKnownProjectPaths,
  projectWorkflowsDir,
  WORKFLOWS_DIR,
} from './modules/studio-reader';
import { createProjectWorkflowWatchSync } from './modules/studio-watch-sync';
import { readActiveSessions, defaultSessionsDir } from './modules/sessions-registry-reader';
import { getBgSessions } from './modules/bg-sessions-reader';
import { syncSessionTails, onTranscriptChanged, getSessionActivity } from './modules/session-tails';
import { invalidateCwdCache, hasResolvedCwd, CLAUDE_DIR } from './utils';
import {
  INSTALLED_PLUGINS_FILE,
  PLANS_DIR,
  PROJECTS_DIR,
  SYNCED_PLUGINS_DIR,
  TASKS_DIR,
  TEAMS_DIR,
} from './ipc/kit';
import { notifyFromRegistry, safeSend } from './app-window';

export async function startWatcher() {
  // Osserva le sessioni dei progetti, i task creati durante le sessioni
  // (~/.claude/tasks/{sessionUUID}/*.json) e i piani (~/.claude/plans/*.md):
  // così i subtab Tasks e Plans si aggiornano live.
  // chokidar 5 è ESM-only: import dinamico per usarlo dal bundle CommonJS.
  const { watch } = await import('chokidar');
  // depth 5: copre anche i transcript dei sub-agenti annidati nei workflow
  // ({hash}/{sessionId}/subagents/workflows/wf_*/agent-*.jsonl), non solo
  // quelli diretti ({hash}/{sessionId}/subagents/agent-*.jsonl, depth 3).
  // Both native workflow locations are source-of-truth for Agent Studio. Project
  // paths are resolved from the same Claude project registry used by the reader.
  const projectWorkflowDirs = new Set(discoverKnownProjectPaths().map(projectWorkflowsDir));
  const watcher = watch(
    [
      PROJECTS_DIR,
      TASKS_DIR,
      PLANS_DIR,
      TEAMS_DIR,
      INSTALLED_PLUGINS_FILE,
      WORKFLOWS_DIR,
      ...projectWorkflowDirs,
    ],
    {
      ignoreInitial: true,
      depth: 5,
      // Le inbox dei team (~/.claude/teams/*/inboxes/*.json) sono code transienti
      // riscritte ogni pochi secondi durante l'attività: senza ignore sarebbero
      // una tempesta di data:changed. Del registry interessa solo config.json.
      // Match anche la dir inboxes stessa (non solo i file dentro), così
      // chokidar non ci scende e non installa watcher su una dir ad alto churn.
      ignored: /[/\\]teams[/\\][^/\\]+[/\\]inboxes([/\\]|$)/,
    }
  );

  // `scopes` dice al renderer quali namespace di query il file cambiato può aver
  // toccato (data-change-scope.ts). `null`/assente = "non lo so" → il renderer
  // invalida tutto, che è il comportamento storico e resta il fallback sicuro.
  const notify = (scopes: DataScope[] | null = null) => {
    safeSend('data:changed', scopes);
  };

  const syncProjectWorkflowDirs = () => {
    const next = new Set(discoverKnownProjectPaths().map(projectWorkflowsDir));
    for (const dir of next) {
      if (projectWorkflowDirs.has(dir)) continue;
      projectWorkflowDirs.add(dir);
      watcher.add(dir);
    }
    for (const dir of [...projectWorkflowDirs]) {
      if (next.has(dir)) continue;
      projectWorkflowDirs.delete(dir);
      void watcher.unwatch(dir);
    }
  };

  // A transcript is often added before its first complete JSONL record. Treat
  // add/change/unlink as one debounced registry update so the authoritative cwd
  // replaces any temporary, lossy hash-derived workflow path.
  //
  // `isResolved` bounds that to the window where it is true. The sync ends in an
  // unscoped `notify()` — every query cache — and a project's transcript path is
  // shaped exactly like a new project's, so without it every append of every live
  // session paid for the whole invalidation. `discoverKnownProjectPaths()` above
  // has already resolved every project on disk, so in steady state this is silent.
  const studioWatchSync = createProjectWorkflowWatchSync({
    projectsDir: PROJECTS_DIR,
    invalidate: invalidateCwdCache,
    isResolved: hasResolvedCwd,
    sync: () => {
      syncProjectWorkflowDirs();
      // The immediate event may have refetched through a temporary hash-derived
      // cwd. Refresh again after the authoritative path is watched; ignoreInitial
      // means an already-present workflow will not emit a second file event.
      notify();
    },
  });

  // Monitor: fold this append into the digest of the session that owns it, if
  // any. `onTranscriptChanged` starts with a Map lookup, so an append belonging
  // to no live session costs one miss — that is why the Monitor needs no
  // watcher of its own on top of this one.
  let activityTimer: NodeJS.Timeout | null = null;
  const pushSessionActivity = () => {
    if (activityTimer) return; // debounce: one push per burst
    activityTimer = setTimeout(() => {
      activityTimer = null;
      safeSend('live:sessionActivity', getSessionActivity());
    }, 250);
  };

  const notifyAndRefreshStudioWatches = (path: string) => {
    studioWatchSync.onEvent(path);
    if (onTranscriptChanged(path)) pushSessionActivity();
    notify(scopesForPath(path, CLAUDE_DIR));
  };

  watcher.on('add', notifyAndRefreshStudioWatches);
  watcher.on('addDir', notifyAndRefreshStudioWatches);
  watcher.on('change', notifyAndRefreshStudioWatches);
  watcher.on('unlink', notifyAndRefreshStudioWatches);
  watcher.on('unlinkDir', notifyAndRefreshStudioWatches);

  // Plugins claude.ai syncs to an account (`plugins/synced/<org>_<account>/`).
  // Only each folder's manifest.json says which are there; the plugin trees
  // below it are rewritten wholesale by a sync round, so the watch stops at the
  // manifest's level and a path the classifier cannot place is dropped here
  // instead of read as "unknown", which would invalidate every query.
  const syncedPluginsWatcher = watch(SYNCED_PLUGINS_DIR, { ignoreInitial: true, depth: 1 });
  const onSyncedPluginsEvent = (path: string) => {
    const scopes = scopesForPath(path, CLAUDE_DIR);
    if (scopes) notify(scopes);
  };
  syncedPluginsWatcher.on('add', onSyncedPluginsEvent);
  syncedPluginsWatcher.on('change', onSyncedPluginsEvent);
  syncedPluginsWatcher.on('unlink', onSyncedPluginsEvent);

  // Registro sessioni vive (~/.claude/sessions/<pid>.json): push dedicato al
  // renderer invece del polling. Il file NON heartbeat-a — la CLI lo riscrive
  // solo sui cambi di stato (vedi sessions-registry-reader.ts) — ma quei cambi
  // sono almeno uno per turno per ogni sessione viva, quindi l'evento NON passa
  // per data:changed (invaliderebbe tutte le query React Query a ogni turno) e
  // viaggia su un canale suo con il payload già letto.
  const sessionsWatcher = watch(defaultSessionsDir(), { ignoreInitial: true, depth: 0 });
  let pushTimer: NodeJS.Timeout | null = null;
  const pushActiveSessions = () => {
    if (pushTimer) return; // debounce: una lettura per raffica di eventi
    pushTimer = setTimeout(async () => {
      pushTimer = null;
      try {
        const sessions = await readActiveSessions();
        safeSend('live:activeSessions', sessions);
        // Same fresh snapshot also feeds the notification diff (transitions only).
        notifyFromRegistry(sessions);
        // ...and reconciles the Monitor's tail cursors: a session that just
        // started gets one, a session that just ended loses its.
        await syncSessionTails(sessions);
        safeSend('live:sessionActivity', getSessionActivity());
      } catch {
        /* lettura fallita: il refetch periodico del renderer copre il buco */
      }
    }, 400);
  };
  sessionsWatcher.on('add', pushActiveSessions);
  sessionsWatcher.on('change', pushActiveSessions);
  sessionsWatcher.on('unlink', pushActiveSessions);

  // Seed the tail cursors with whatever is already running. The watchers above
  // only report changes, so without this the Monitor would stay blank until the
  // first status transition — which for a session parked in `waiting` (exactly
  // the one worth surfacing) may never come.
  try {
    await syncSessionTails(await readActiveSessions());
  } catch {
    /* read failed: the next registry event re-syncs */
  }

  // Background agents (~/.claude/jobs/<id>/state.json + daemon/roster.json):
  // push the fresh BgSession[] on its own channel so the Agent View updates
  // live instead of polling. state.json rewrites frequently while an agent
  // works, so debounce like the sessions registry above. Dedicated channel
  // (not data:changed) so these heartbeats don't invalidate every query.
  const bgWatcher = watch([join(CLAUDE_DIR, 'jobs'), join(CLAUDE_DIR, 'daemon')], {
    ignoreInitial: true,
    depth: 2,
  });
  let bgPushTimer: NodeJS.Timeout | null = null;
  const pushBgSessions = () => {
    if (bgPushTimer) return; // debounce: one read per burst of events
    bgPushTimer = setTimeout(() => {
      bgPushTimer = null;
      try {
        safeSend('live:bgSessions', getBgSessions());
      } catch {
        /* read failed: the renderer's slow refetch covers the gap */
      }
    }, 400);
  };
  bgWatcher.on('add', pushBgSessions);
  bgWatcher.on('change', pushBgSessions);
  bgWatcher.on('unlink', pushBgSessions);
}
