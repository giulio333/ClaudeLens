import { app, BrowserWindow, ipcMain, Menu } from 'electron';

import { resetInsights } from './modules/ai-insights';
import { useDevClaudelensDir } from './modules/claudelens-dir';
import {
  initTelemetry,
  track,
  trackExit,
  trackError,
  queueFatalError,
  flushPendingError,
} from './modules/telemetry';
import { disposeAllTerminals } from './modules/terminal-manager';
import { registerScreenshotHandlers } from './screenshotFixtures';
import { registerMemoryIpc } from './ipc/memory';
import { registerAppIpc } from './ipc/app';
import { registerSessionsIpc } from './ipc/sessions';
import { registerChatIpc } from './ipc/chat';
import { registerEntitiesIpc } from './ipc/entities';
import { registerProjectDataIpc } from './ipc/project-data';
import { registerProjectsIpc } from './ipc/projects';
import { registerAiIpc, stopAiRun } from './ipc/ai';
import { closeAllControlDirs, registerTerminalIpc } from './ipc/terminal';
import { registerLiveIpc } from './ipc/live';
import {
  createWindow,
  destroyTray,
  getMainWindow,
  resetStatus,
  setupContentSecurityPolicy,
} from './app-window';
import { startWatcher } from './watcher';

// Use an in-memory "mock" keychain for Chromium's encrypted storage (os_crypt)
// instead of the OS keychain. Must be set before the app is ready. ClaudeLens
// stores nothing sensitive in Chromium (no web logins/cookies, no safeStorage;
// all its state lives in ~/.claudelens and ~/.claude), so this is safe — and it
// stops macOS from popping a "<app> Safe Storage" Keychain permission dialog at
// launch, which Chromium would otherwise raise the first time its network/cookie
// store initializes (notably on unsigned builds, which is how ClaudeLens ships).
// If a future feature needs safeStorage-backed secrets, revisit this.
app.commandLine.appendSwitch('use-mock-keychain');

// A dev build keeps its own state dir (~/.claudelens-dev) so running the repo
// never consumes the packaged app's preferences — see modules/claudelens-dir.ts.
if (!app.isPackaged) useDevClaudelensDir();

// Every handler is registered here, before app.whenReady(): screenshot mode
// replaces some of them there, and its handlers must win.
registerMemoryIpc();
registerAppIpc();
registerSessionsIpc();
registerChatIpc();
registerEntitiesIpc();
registerProjectDataIpc();
registerProjectsIpc();
registerAiIpc();
registerTerminalIpc();
registerLiveIpc();

// Crash reporting, behind the same opt-out toggle as usage telemetry.
//
// `uncaughtExceptionMonitor` observes without swallowing: Node still applies its
// default (print the stack, exit), so registering it changes nothing about how
// the app behaves on a fatal error — it only gets a chance to record it before
// the process dies. An unhandled promise rejection lands here too, because
// Node's default (`--unhandled-rejections=throw`) re-raises it as an uncaught
// exception when no `unhandledRejection` listener exists — which is exactly why
// we don't register one: doing so would silently make rejections non-fatal.
//
// The report is written to disk synchronously (an async POST would never leave a
// dying process) and sent on the next launch by `flushPendingError()`.
process.on('uncaughtExceptionMonitor', error => queueFatalError(error));

// The renderer died on its own (OOM, GPU fault, killed). The main process is
// still alive here, so this one can go out immediately. `clean-exit` is the
// normal window teardown, not a crash.
app.on('render-process-gone', (_event, contents, details) => {
  const win = getMainWindow();
  if (win && !win.isDestroyed() && contents === win.webContents) {
    resetStatus();
  }
  if (details.reason === 'clean-exit') return;
  void trackError(
    new Error(`Renderer process gone: ${details.reason} (exit code ${details.exitCode})`),
    { kind: 'crash' }
  );
});

app.whenReady().then(() => {
  if (process.env.SCREENSHOT_MODE) {
    registerScreenshotHandlers(ipcMain);
  }
  // Anonymous telemetry: set the opt-out gate, then send one launch event
  // (no-op when opted out / in screenshot mode). Sent via Node https, not
  // electron.net, so it never triggers the macOS Keychain prompt. See
  // modules/telemetry.ts.
  initTelemetry();
  void track('app_started');
  // Ship the crash report the previous run left behind, if any.
  void flushPendingError();
  // Rimuove del tutto la menu bar nativa su Windows/Linux (incl. il toggle con Alt).
  // Su macOS la lasciamo: ospita l'app menu di sistema (Cmd+Q, copia/incolla, ecc.).
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  setupContentSecurityPolicy();
  createWindow();
  if (!process.env.SCREENSHOT_MODE) void startWatcher();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // Closing the window must not leave orphan `claude` PTYs running. On macOS the
  // app stays alive in the dock (no quit → `will-quit` never fires), so dispose
  // the terminals here too — they should die with the window on every platform.
  disposeAllTerminals();
  // Same rationale for an in-flight `ai:run` child: its stream target is gone, so
  // kill it rather than let it keep running (and streaming into a dead sender).
  stopAiRun();
  // A Notes AI run has no one left to answer: abort it rather than spend tokens.
  resetInsights();
  // The sessions went with the window: the menu bar and the Dock forget them.
  resetStatus();
  if (process.platform !== 'darwin') app.quit();
});

// Send one `app_exited` event (with how long the app was open) before quitting,
// so we can gauge usage time. The first `before-quit` is deferred just long
// enough to let the event reach the network (capped at ~2s inside trackExit);
// re-quitting after that proceeds normally. No-op/instant when opted out.
let exitTracked = false;
app.on('before-quit', event => {
  if (exitTracked) return;
  exitTracked = true;
  event.preventDefault();
  void trackExit().finally(() => app.quit());
});

// Embedded-terminal PTYs are real `claude` processes: kill them on shutdown so
// none outlive the app.
app.on('will-quit', () => {
  disposeAllTerminals();
  resetInsights();
  destroyTray();
  closeAllControlDirs();
});
