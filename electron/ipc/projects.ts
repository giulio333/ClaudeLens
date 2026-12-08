// IPC: projects (description, duplicates, purge).

import { ipcMain } from 'electron';
import { basename, isAbsolute } from 'path';

import { readProjectClaudeMd } from '../modules/claude-md-reader';
import { deriveProjectDescription } from '../modules/project-description';
import { detectDuplicateProjects } from '../modules/duplicate-detector';
import { planProjectPurge, runProjectPurge } from '../modules/project-purger';
import { resolveRealPath, invalidateCwdCache } from '../utils';
import {
  IpcResult,
  PROJECTS_DIR,
  assertValidHash,
  claudeEnv,
  err,
  handleIpc,
  ok,
  resolveProjectPathForPlan,
} from './kit';

// Purging a project is delegated to the CLI (`claude project purge`), the only
// one that can enumerate its own state: beyond `projects/<hash>/` it touches
// tasks, file-history, the `~/.claude.json` entry and the filter over
// `history.jsonl`. See `modules/project-purger.ts`.
//
// The renderer passes a hash, never a path: the real path is resolved here from
// the registry, so no arbitrary path can reach the command. What the dialog
// displays is in any case the path the CLI itself declares in the plan.
function purgeTargetPath(hash: string): string {
  assertValidHash(hash);
  return resolveRealPath(PROJECTS_DIR, hash);
}

function purgeError(e: any): IpcResult<never> {
  if (e?.code === 'ENOENT') {
    return err(
      `'claude' CLI not found in PATH. ClaudeLens delegates project deletion to \`claude project purge\`.`
    );
  }
  return err(e?.stderr || e?.message || String(e));
}

export function registerProjectsIpc(): void {
  ipcMain.handle('projects:planPurge', async (_event, hash: string) => {
    try {
      return ok(
        await planProjectPurge(purgeTargetPath(hash), {
          env: claudeEnv(),
          resolveProjectPath: resolveProjectPathForPlan,
        })
      );
    } catch (e) {
      return purgeError(e);
    }
  });

  ipcMain.handle('projects:purge', async (_event, hash: string) => {
    try {
      const result = await runProjectPurge(purgeTargetPath(hash), {
        env: claudeEnv(),
        resolveProjectPath: resolveProjectPathForPlan,
      });
      // The project folder is gone: the cwd resolved for that hash is now a cache
      // entry no read can confirm any more. A refused purge deleted nothing, so its
      // cache entry is still the truth — and dropping it would make the next plan
      // re-read every transcript for no reason.
      if (result.status !== 'refused') invalidateCwdCache(hash);
      return ok(result);
    } catch (e) {
      return purgeError(e);
    }
  });

  // The one-line description shown under the project name. Derived from the
  // project's CLAUDE.md, which is read as a source only — the user's own wording
  // is stored renderer-side in the prefs store and never written back here.
  ipcMain.handle('projects:getDescription', async (_event, realPath: string) => {
    try {
      if (typeof realPath !== 'string' || !isAbsolute(realPath)) {
        return err('A project path is required');
      }
      const source = await readProjectClaudeMd(realPath);
      if (!source) return ok(null);
      const derived = deriveProjectDescription(source.content, {
        projectName: basename(realPath),
      });
      return ok(derived ? { ...derived, filePath: source.filePath } : null);
    } catch (e) {
      return err(e);
    }
  });

  handleIpc('projects:detectDuplicates', async () => {
    return detectDuplicateProjects(PROJECTS_DIR);
  });
}
