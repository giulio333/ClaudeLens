// IPC: settings, prefs, notifications, telemetry, updates, config, clipboard.

import { app, clipboard, ipcMain } from 'electron';
import { join } from 'path';

import { readInstalledClaudeVersion } from '../modules/claude-cli';
import { readEffectiveConfig } from '../modules/config-reader';
import { readPrefs, setPref } from '../modules/prefs-store';
import { checkForUpdates, RELEASES_PAGE_URL } from '../modules/update-checker';
import { track, trackError, isTelemetryEnabled, setTelemetryEnabled } from '../modules/telemetry';
import { parseStatusSummary } from '../modules/status-surface';
import { CLAUDE_DIR } from '../utils';
import { claudeEnv, err, handleIpc, ok } from './kit';
import { applyStatus, clearBadge } from '../app-window';

export function registerAppIpc(): void {
  ipcMain.handle('settings:getCleanupPeriodDays', async () => {
    try {
      const { readFileSync, existsSync } = require('fs') as typeof import('fs');
      const settingsPath = join(CLAUDE_DIR, 'settings.json');
      if (!existsSync(settingsPath)) return ok(30);
      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      const days = typeof settings.cleanupPeriodDays === 'number' ? settings.cleanupPeriodDays : 30;
      return ok(days);
    } catch {
      return ok(30);
    }
  });

  // ClaudeLens UI preferences (pinned projects/sessions, session tags) persisted
  // to ~/.claudelens/preferences.json — see modules/prefs-store.ts.
  handleIpc('prefs:getAll', async () => {
    return readPrefs();
  });

  handleIpc('prefs:set', async (key: string, value: unknown) => {
    setPref(key, value);
    return true;
  });

  // Clear the notification dock badge (renderer calls this when the user dismisses
  // a toast / acts on a notification while the window is already up).
  handleIpc('notifications:clearBadge', async () => {
    clearBadge();
    return true;
  });

  // The open sessions as the tabs show them, for the menu bar and the Dock; null
  // (the preference off, no session open) clears both. Checked before use: a
  // shape the renderer never sends is an error, and the surfaces keep what they had.
  handleIpc('notifications:setStatus', async (input: unknown) => {
    applyStatus(parseStatusSummary(input));
    return true;
  });

  // Anonymous usage telemetry (Aptabase) opt-out toggle — see modules/telemetry.ts.
  handleIpc('telemetry:isEnabled', async () => {
    return isTelemetryEnabled();
  });

  handleIpc('telemetry:setEnabled', async (value: boolean) => {
    setTelemetryEnabled(value === true);
    return true;
  });

  // Anonymous feature-usage events fired from the renderer (view opened, chat
  // started, export done, …). Defense-in-depth sanitizer: only a well-formed
  // event name and flat string/number props survive, and strings are capped — so
  // even a buggy/compromised renderer can't smuggle session content, paths, or
  // other sensitive data into telemetry. `track()` itself is still opt-out gated.
  handleIpc('telemetry:track', async (name: unknown, props: unknown) => {
    if (typeof name !== 'string' || !/^[a-z0-9_]{1,40}$/i.test(name)) return false;
    let safe: Record<string, string | number> | undefined;
    if (props && typeof props === 'object' && !Array.isArray(props)) {
      safe = {};
      for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
        if (Object.keys(safe).length >= 10) break;
        if (!/^[a-z0-9_]{1,40}$/i.test(k)) continue;
        if (typeof v === 'number' && Number.isFinite(v)) safe[k] = v;
        else if (typeof v === 'string') safe[k] = v.slice(0, 80);
      }
    }
    void track(name, safe);
    return true;
  });

  // Renderer-side crashes (React render errors, window `error`/`unhandledrejection`).
  // The renderer sends the three raw fields; the scrubbing that strips paths,
  // usernames and project names happens main-side in `trackError`, so it applies
  // no matter which side reported the error.
  handleIpc('telemetry:trackError', async (payload: unknown, kind: unknown, severity: unknown) => {
    if (!payload || typeof payload !== 'object') return false;
    const p = payload as { name?: unknown; message?: unknown; stack?: unknown };
    if (typeof p.message !== 'string') return false;
    void trackError(
      {
        name: typeof p.name === 'string' ? p.name : 'Error',
        message: p.message,
        stack: typeof p.stack === 'string' ? p.stack : undefined,
      },
      {
        kind: kind === 'crash' || kind === 'unhandled' ? kind : 'handled',
        severity: severity === 'fatal' ? 'fatal' : 'error',
      }
    );
    return true;
  });

  // Update check against the GitHub releases API — see modules/update-checker.ts.
  // No auto-download/install (the app ships unsigned, macOS would quarantine a
  // silently swapped bundle); the renderer shows a notice linking to the release.
  // Screenshot mode stays offline and banner-free, like telemetry.
  handleIpc('updates:check', async () => {
    if (process.env.SCREENSHOT_MODE) {
      const v = app.getVersion();
      return {
        currentVersion: v,
        latestVersion: v,
        updateAvailable: false,
        releaseName: null,
        releaseUrl: RELEASES_PAGE_URL,
        publishedAt: null,
      };
    }
    return await checkForUpdates(app.getVersion());
  });

  // Which Claude Code the user actually has installed, asked straight to the CLI
  // (`claude --version`) rather than to the Agent SDK handshake: this runs at
  // launch to decide whether to show the "your CLI is behind this build" notice,
  // and the handshake is both slow and cwd-scoped (an untrusted dir answers
  // nothing). The comparison against the required version lives renderer-side —
  // the requirement is `claudeCodeVersion` in package.json, which the renderer
  // already imports for Settings → General.
  //
  // The read goes through `readInstalledClaudeVersion`, which takes no executable
  // on purpose: this handler used to pass `resolveClaudeExecutablePath()`, and in
  // a packaged app that resolver returns the CLI binary vendored inside
  // `@anthropic-ai/claude-agent-sdk-{platform}-{arch}` (asar-unpacked) — the
  // version THIS BUILD ships, so SDK 0.3.220 answers "2.1.220" whatever the user
  // installed. That binary exists for the SDK, which cannot spawn from inside the
  // asar (`chat-runner`, `config-reader`); asking it `--version` printed the exact
  // number the SDK handshake used to print, i.e. the bug that switching to the CLI
  // was meant to fix. A user on 2.1.232 was still told 2.1.220 on the packaged
  // Windows build, while in dev the resolver returns undefined, the PATH CLI
  // answered, and the bug stayed invisible.
  ipcMain.handle('updates:claudeCodeVersion', async () => {
    try {
      if (process.env.SCREENSHOT_MODE) return ok({ version: null });
      return ok({ version: await readInstalledClaudeVersion(claudeEnv()) });
    } catch (e: any) {
      if (e?.code === 'ENOENT') return err(`'claude' CLI not found in PATH.`);
      return err(e?.stderr || e?.message || String(e));
    }
  });

  // Reads the effective Claude Code configuration via the official Agent SDK.
  // `cwd` is optional; when omitted the reader resolves against the user's home
  // (the global/user scope shown by the Settings page).
  handleIpc('config:getEffective', async (cwd?: string) => {
    return await readEffectiveConfig(cwd);
  });

  // The terminal pane's clipboard, read/written through the main process rather
  // than `navigator.clipboard`: the packaged renderer is loaded from `file://`,
  // where the async Clipboard API's read path depends on a permission the app
  // never grants. Electron's own module has no such gate. The Windows/Linux
  // copy-paste bindings use both (macOS gets the native Cmd+V paste), and every
  // platform writes through here when a program in the pane copies with OSC 52 —
  // Claude Code's `c to copy` over ssh (#293) — see TerminalPane.
  handleIpc('clipboard:readText', async () => {
    return clipboard.readText();
  });

  handleIpc('clipboard:writeText', async (text: string) => {
    clipboard.writeText(text);
    return null;
  });
}
