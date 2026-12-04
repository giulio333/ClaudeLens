import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  session,
  shell,
  Tray,
} from 'electron';
import { basename, delimiter, isAbsolute, join, sep } from 'path';
import os from 'os';
import { randomUUID } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { execFile, ChildProcess } from 'child_process';

import { listProjectsWithMemory, readMemory } from './modules/memory-reader';
import { createTopic, updateTopic, deleteTopic, TopicInput } from './modules/memory-writer';
import {
  calculateCostSummary,
  getSessionList,
  getProjectUsage,
  getPricingMeta,
} from './modules/cost-tracker';
import {
  readGlobalClaudeMd,
  getClaudeMdHierarchy,
  writeClaudeMdFile,
  readProjectClaudeMd,
} from './modules/claude-md-reader';
import { deriveProjectDescription } from './modules/project-description';
import { readProjectRules } from './modules/rules-reader';
import { readTextFile } from './modules/safe-fs';
import {
  readChatSessionViaSdk,
  readSubagentTranscriptViaSdk,
  type SessionSource,
} from './modules/session-reader';
import { readSessionSubagentsViaSdk } from './modules/subagents-reader';
import { searchSessions, type SearchRequest } from './modules/session-search';
import { readExchange } from './modules/session-exchange';
import type { ExchangeRequest } from './shared/exchange-types';
import { scanPromptCandidates } from './modules/playbook-reader';
import {
  readPlaybook,
  createPromptTemplate,
  updatePromptTemplate,
  deletePromptTemplate,
  dismissPrompt,
} from './modules/playbook-store';
import { readSessionNotes, writeSessionNotes } from './modules/notes-store';
import { resolveVaultFile, resolveVaultLinks, type VaultLinkAnswer } from './modules/vault-index';
import { readLocalImage, type LocalImageAnswer } from './modules/local-image';
import { createProjectRootGuard, listProjectDir, readProjectFile } from './modules/project-files';
import { getSessionArtifacts, deleteSessionArtifacts } from './modules/session-deleter';
import { getProjectTasks } from './modules/tasks-reader';
import { getProjectPlans, getUnlinkedPlans } from './modules/plans-reader';
import { getProjectWorkflows, getWorkflowRun } from './modules/workflows-reader';
import { getProjectTeams, getTeamDetail } from './modules/teams-reader';
import { scopesForPath, type DataScope } from './modules/data-change-scope';
import { getGlobalSkills, getAllSkills } from './modules/skills-reader';
import { getGlobalAgents, getProjectAgents } from './modules/agents-reader';
import { getInstalledPlugins } from './modules/plugins-reader';
import {
  getStudioLibrary,
  getBlueprintDetail,
  isKnownProjectPath,
  discoverKnownProjectPaths,
  projectWorkflowsDir,
  WORKFLOWS_DIR,
} from './modules/studio-reader';
import {
  createBlueprint as createStudioBlueprint,
  saveBlueprint,
  deleteBlueprint,
  writeNativeScript,
} from './modules/studio-writer';
import { compileBlueprint, validateBlueprint, type Blueprint } from './modules/studio-compiler';
import { createProjectWorkflowWatchSync } from './modules/studio-watch-sync';
import { createSkill, SkillInput } from './modules/skills-writer';
import { createAgent, AgentInput } from './modules/agents-writer';
import { getGlobalMcp } from './modules/mcp-reader';
import { buildDispatchBgArgs, buildAiRunArgs } from './modules/claude-cli-args';
import { spawnClaude, execClaude, readInstalledClaudeVersion } from './modules/claude-cli';
import { claudeExtraDirs, sdkExecutableOption } from './modules/claude-executable';
import { readEffectiveConfig } from './modules/config-reader';
import {
  ChatSession,
  ChatSessionParams,
  CanUseTool,
  PermissionResult,
} from './modules/chat-runner';
import type { PermissionDecision } from './shared/chat-types';
import { AI_SETTINGS_KEY, normalizeAiSettings } from './shared/ai-settings';
import {
  aiModelPrices,
  cancelInsight,
  resetInsights,
  runInsight,
  sdkQuery,
} from './modules/ai-insights';
import { toPermissionRequest, toPermissionResult } from './modules/chat-permissions';
import { parseSideQuestionRequest } from './modules/side-question';
import { readPrefs, setPref } from './modules/prefs-store';
import { claudelensDir, useDevClaudelensDir } from './modules/claudelens-dir';
import { checkForUpdates, RELEASES_PAGE_URL } from './modules/update-checker';
import {
  initTelemetry,
  track,
  trackExit,
  trackError,
  queueFatalError,
  flushPendingError,
  isTelemetryEnabled,
  setTelemetryEnabled,
} from './modules/telemetry';
import {
  createTerminal,
  writeTerminal,
  resizeTerminal,
  killTerminal,
  disposeAllTerminals,
  reserveTerminalResume,
  resolveClaudeCommand,
} from './modules/terminal-manager';
import {
  deleteRemoteHost,
  findRemoteHost,
  readRemoteHosts,
  saveRemoteHost,
} from './modules/remote-hosts-store';
import {
  buildRemoteCommand,
  buildSshArgs,
  controlPathFor,
  createExitMarkerScanner,
  createLaunchMarkerScanner,
  remoteExitCode,
  sshCommand,
} from './modules/remote-ssh';
import { RemoteLens, type LensSpawner } from './modules/remote-lens';
import type { RemoteHostInput, RemoteLaunchMode } from './shared/remote-host';
import { readActiveSessions, defaultSessionsDir } from './modules/sessions-registry-reader';
import { createRegistryDiffState, diffRegistry } from './modules/notifications/registry-diff';
import {
  NOTIFY_ENABLED_KEY,
  NOTIFY_OS_KEY,
  DEFAULT_NOTIFY_PREFS,
  type NotificationEvent,
  type NotificationKind,
  type NotificationPrefs,
} from './modules/notifications/types';
import {
  brandMarkGlyph,
  dockBadgeText,
  hasNewWait,
  isWorking,
  parseStatusSummary,
  sublabelsShown,
  trayModel,
  trayTitle,
  waitingIds,
  type TrayModel,
} from './modules/status-surface';
import type { StatusSummary } from './shared/status-surface';
import { getBgSessions } from './modules/bg-sessions-reader';
import { startLiveMonitor, stopLiveMonitor } from './modules/live-monitor';
import { syncSessionTails, onTranscriptChanged, getSessionActivity } from './modules/session-tails';
import { detectDuplicateProjects } from './modules/duplicate-detector';
import { planProjectPurge, runProjectPurge } from './modules/project-purger';
import {
  resolveRealPath,
  invalidateCwdCache,
  hasResolvedCwd,
  canonicalize,
  CLAUDE_DIR,
  isValidSessionId,
} from './utils';
import { registerScreenshotHandlers } from './screenshotFixtures';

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

const PROJECTS_DIR = join(CLAUDE_DIR, 'projects');
const TASKS_DIR = join(CLAUDE_DIR, 'tasks');
const PLANS_DIR = join(CLAUDE_DIR, 'plans');
// Registry dei team di agenti: i config.json cambiano quando i membri joinano
// (prima ancora che esistano transcript), quindi va osservato anche lui.
const TEAMS_DIR = join(CLAUDE_DIR, 'teams');
// installed_plugins.json: rinfresca la sezione Plugins su install/update/remove
// (la cache dei plugin cambia spesso e non va osservata interamente).
const INSTALLED_PLUGINS_FILE = join(CLAUDE_DIR, 'plugins', 'installed_plugins.json');
const SYNCED_PLUGINS_DIR = join(CLAUDE_DIR, 'plugins', 'synced');

type IpcResult<T> = { data: T | null; error: string | null };
type ExportSaveResult = { canceled: boolean; filePath: string | null };

// Un hash di progetto è il nome di una cartella figlia diretta di PROJECTS_DIR:
// rifiuta separatori/traversal per impedire operazioni fuori da PROJECTS_DIR.
function assertValidHash(hash: string): void {
  if (
    typeof hash !== 'string' ||
    hash.length === 0 ||
    hash === '.' ||
    hash === '..' ||
    hash.includes('/') ||
    hash.includes('\\') ||
    hash.includes('\0')
  ) {
    throw new Error(`Invalid project hash: ${JSON.stringify(hash)}`);
  }
}

// Valida l'hash e costruisce il path della cartella progetto in un colpo solo,
// così nessun handler può dimenticare la validazione (vedi #13).
function projectDir(hash: string): string {
  assertValidHash(hash);
  return join(PROJECTS_DIR, hash);
}

const CLAUDE_MD_BASENAMES: ReadonlySet<string> = new Set(['CLAUDE.md', 'CLAUDE.local.md']);

// Un filename fornito dal renderer dev'essere un singolo segmento (no traversal):
// gli handler memory/sessions lo concatenano a un dir di progetto già validato.
function assertValidFilename(filename: string): void {
  if (
    typeof filename !== 'string' ||
    filename.length === 0 ||
    filename === '.' ||
    filename === '..' ||
    filename !== basename(filename) ||
    filename.includes('\\') ||
    filename.includes('\0')
  ) {
    throw new Error(`Invalid filename: ${JSON.stringify(filename)}`);
  }
}

interface SafeWritePathOptions {
  allowedBasenames?: ReadonlySet<string>;
  // I CLAUDE.md di progetto possono stare fuori dalla home (realPath = cwd letto dal .jsonl),
  // quindi il containment nella home si applica solo ai path sotto ~/.claude (markdownFile:*).
  // Gli agenti/skill di progetto vivono in {projectPath}/.claude/agents|skills/, fuori da CLAUDE_DIR
  // ma sempre sotto home — quindi markdownFile:* usa requireUnderHome.
  requireUnderHome?: boolean;
  // Confinamento più stretto a una directory specifica.
  requireUnder?: string;
  // Per markdownFile:*: accetta solo path sotto ~/.claude (global agents/skills/
  // plans/CLAUDE.md) oppure dentro un segmento `{progetto}/.claude/agents|skills/`
  // (entità di progetto). Blocca qualunque altro .md sotto la home (es. un README
  // di progetto), restringendo il blast radius all'invariante ~/.claude + .claude/.
  markdownEntityScope?: boolean;
  // Skip the `.md`-only basename check. Used by skills:* file IPC, which edits
  // arbitrary supporting files (scripts, json, …) confined via `requireUnder`.
  allowAnyExtension?: boolean;
}

// Valida un path fornito dal renderer prima di scriverci/cancellarlo (vedi #14):
// dev'essere assoluto, normalizzato (collassa `..`/`.`) e con un basename ammesso
// (allowlist) oppure `.md`; opzionalmente contenuto nella home. Ritorna il path normalizzato.
function assertSafeWritePath(filePath: string, opts: SafeWritePathOptions = {}): string {
  if (!filePath || typeof filePath !== 'string') throw new Error('Missing filePath');
  if (!isAbsolute(filePath)) throw new Error('Path must be absolute');
  // Canonicalize (resolve symlinks of the deepest existing ancestor) so a planted
  // symlink can't make a lexically-in-bounds path write/delete outside the base.
  const resolved = canonicalize(filePath);
  // Canonicalize the comparison bases too, so a symlinked home / ~/.claude
  // (common on macOS) doesn't make a legitimately-in-bounds canonical path fail.
  if (opts.requireUnderHome) {
    const home = canonicalize(os.homedir());
    if (resolved !== home && !resolved.startsWith(home + sep)) {
      throw new Error('Path must be under home directory');
    }
  }
  if (opts.requireUnder) {
    const baseDir = canonicalize(opts.requireUnder);
    if (resolved !== baseDir && !resolved.startsWith(baseDir + sep)) {
      throw new Error(`Path must be under ${baseDir}`);
    }
  }
  if (opts.markdownEntityScope) {
    const claudeDir = canonicalize(CLAUDE_DIR);
    const underClaude = resolved === claudeDir || resolved.startsWith(claudeDir + sep);
    // Project-scoped agents/skills live at {projectRealPath}/.claude/(agents|skills)/…
    const inProjectEntityDir =
      resolved.includes(`${sep}.claude${sep}agents${sep}`) ||
      resolved.includes(`${sep}.claude${sep}skills${sep}`);
    if (!underClaude && !inProjectEntityDir) {
      throw new Error('Path must be under ~/.claude or a project .claude/agents|skills directory');
    }
  }
  const base = basename(resolved);
  if (opts.allowedBasenames) {
    if (!opts.allowedBasenames.has(base)) throw new Error(`Refusing to write file: ${base}`);
  } else if (!opts.allowAnyExtension && !base.toLowerCase().endsWith('.md')) {
    throw new Error('Only .md files are allowed');
  }
  return resolved;
}

function ok<T>(data: T): IpcResult<T> {
  return { data, error: null };
}

function err<T>(e: unknown): IpcResult<T> {
  return { data: null, error: e instanceof Error ? e.message : String(e) };
}

// Build the env for spawning the `claude` CLI. A GUI-launched app may not inherit
// the user's interactive-shell PATH, so we prepend common install locations using
// the platform path delimiter (':' on Unix, ';' on Windows). `~/.claude/local` is
// where the CLI's own `migrate-installer` puts it and is prepended everywhere;
// the FHS-ish dirs are Unix-only (on Windows the CLI lands on the user PATH, as
// `claude.cmd` from npm or `claude.exe` in `%USERPROFILE%\.local\bin`).
// The same list, in the same order, is where the SDK chat looks for a `claude`
// when its bundled CLI is missing (#289), so the two cannot disagree.
function claudeEnv(): NodeJS.ProcessEnv {
  const PATH = [...claudeExtraDirs(), process.env.PATH || ''].filter(Boolean).join(delimiter);
  return { ...process.env, PATH };
}

function cleanDefaultFilename(filename: string, extension: string): string {
  const fallback = `claudelens-export${extension}`;
  const base = basename(filename || fallback)
    // eslint-disable-next-line no-control-regex -- intentionally strip control chars from filenames
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  const normalized = base || fallback;
  return normalized.toLowerCase().endsWith(extension) ? normalized : `${normalized}${extension}`;
}

async function chooseExportPath(
  defaultFilename: string,
  extension: string,
  filters: Electron.FileFilter[]
): Promise<ExportSaveResult> {
  const options: Electron.SaveDialogOptions = {
    defaultPath: cleanDefaultFilename(defaultFilename, extension),
    filters,
  };
  const result = mainWindow
    ? await dialog.showSaveDialog(mainWindow, options)
    : await dialog.showSaveDialog(options);

  if (result.canceled || !result.filePath) return { canceled: true, filePath: null };

  const filePath = result.filePath.toLowerCase().endsWith(extension)
    ? result.filePath
    : `${result.filePath}${extension}`;
  return { canceled: false, filePath };
}

// Serializza MemoryData (Map non è trasferibile via IPC)
function serializeMemoryData(md: Awaited<ReturnType<typeof readMemory>>) {
  return {
    index: md.index,
    topics: Object.fromEntries(md.topics),
    memoryMd: md.memoryMd,
    projectLevelIndex: md.projectLevelIndex,
    projectLevelTopics: Object.fromEntries(md.projectLevelTopics),
    projectLevelMemoryMd: md.projectLevelMemoryMd,
  };
}

let mainWindow: BrowserWindow | null = null;

// Push to the renderer only when the window and its webContents are still alive.
// A bare `mainWindow?.webContents.send(...)` guards a null window but not a
// destroyed one: a file-watcher event firing while the window is closing or
// reloading throws "Object has been destroyed" from the main process.
function safeSend(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

// ─── Notifications ───────────────────────────────────────────────────────────
// A small engine that turns session lifecycle into user-facing notifications.
// The registry source is diffed for transitions (registry-diff.ts); the in-app
// chat feeds events directly off its existing callbacks. Each event is gated by
// the user's preferences, always pushed to the renderer (transient toast), and —
// only when the window is unfocused — mirrored to a native OS notification + a
// dock badge. See modules/notifications/.
const registryDiffState = createRegistryDiffState();
let badgeCount = 0;

function readNotifyPrefs(): NotificationPrefs {
  const p = readPrefs();
  return {
    enabled:
      typeof p[NOTIFY_ENABLED_KEY] === 'boolean'
        ? (p[NOTIFY_ENABLED_KEY] as boolean)
        : DEFAULT_NOTIFY_PREFS.enabled,
    os:
      typeof p[NOTIFY_OS_KEY] === 'boolean'
        ? (p[NOTIFY_OS_KEY] as boolean)
        : DEFAULT_NOTIFY_PREFS.os,
  };
}

function windowFocused(): boolean {
  return !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused();
}

// Bring the app to the foreground (clicking an OS notification) and clear the badge.
function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function clearBadge(): void {
  badgeCount = 0;
  refreshBadge();
}

// ─── Session state in the menu bar and the Dock ──────────────────────────────
// What the tabs say, outside the window (`notifications:setStatus`, from the
// renderer's StatusMirror; the words are in modules/status-surface.ts). On macOS
// a menu bar item names what most needs the user and lists every open session;
// the Dock's badge counts the waits until they are answered, and the app icon
// wears a bar while Claude works (the taskbar button's progress elsewhere). A
// new wait bounces the Dock, or flashes the taskbar button, while the window is
// in the background.
let statusSummary: StatusSummary | null = null;
let statusWaits: ReadonlySet<string> = new Set();
// The first summary after a (re)load reports waits that are not new.
let statusPrimed = false;
let statusTray: Tray | null = null;
let traySpin: ReturnType<typeof setInterval> | null = null;

// The one writer of the Dock's badge: the waits, else the notifications count.
function refreshBadge(): void {
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setBadge(dockBadgeText(statusWaits.size, badgeCount));
  }
}

function applyStatus(next: StatusSummary | null): void {
  const waits = waitingIds(next);
  if (statusPrimed && hasNewWait(statusWaits, waits) && !windowFocused()) requestAttention();
  statusSummary = next;
  statusWaits = waits;
  statusPrimed = true;
  refreshBadge();
  refreshProgress();
  refreshTray();
}

// The renderer went away (reload, crash, window closed): what it said is void.
function resetStatus(): void {
  applyStatus(null);
  statusPrimed = false;
}

function requestAttention(): void {
  if (process.platform === 'darwin') app.dock?.bounce('informational');
  else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(true);
}

function refreshProgress(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // Above 1 is the indeterminate bar: how long a turn will take is not known.
  mainWindow.setProgressBar(isWorking(statusSummary) ? 2 : -1);
}

function refreshTray(): void {
  if (process.platform !== 'darwin' || process.env.SCREENSHOT_MODE) return;
  const model = statusSummary ? trayModel(statusSummary) : null;
  if (!model) return destroyTray();
  if (!statusTray) {
    const icon = nativeImage.createFromBitmap(brandMarkGlyph(32), {
      width: 32,
      height: 32,
      scaleFactor: 2,
    });
    icon.setTemplateImage(true);
    statusTray = new Tray(icon);
    statusTray.setToolTip('ClaudeLens sessions');
  }
  statusTray.setContextMenu(trayMenu(model));
  spinTray(model);
}

// A row brings its session on screen: the renderer knows the tab by its id.
function trayMenu(model: TrayModel): Menu {
  const twoLines = sublabelsShown(process.getSystemVersion());
  return Menu.buildFromTemplate([
    ...model.items.map(item => ({
      label: twoLines ? item.label : `${item.label} · ${item.sublabel}`,
      sublabel: twoLines ? item.sublabel : undefined,
      click: () => {
        focusMainWindow();
        safeSend('notifications:restoreSession', item.id);
      },
    })),
    { type: 'separator' as const },
    { label: 'Open ClaudeLens', click: focusMainWindow },
  ]);
}

function spinTray(model: TrayModel): void {
  if (traySpin) clearInterval(traySpin);
  traySpin = null;
  let frame = 0;
  statusTray?.setTitle(trayTitle(model, frame));
  if (!model.spinning) return;
  traySpin = setInterval(() => statusTray?.setTitle(trayTitle(model, ++frame)), 400);
}

function destroyTray(): void {
  if (traySpin) clearInterval(traySpin);
  traySpin = null;
  statusTray?.destroy();
  statusTray = null;
}

// Gate, push, and (when unfocused) mirror a single notification.
function emitNotification(event: NotificationEvent): void {
  const prefs = readNotifyPrefs();
  if (!prefs.enabled || process.env.SCREENSHOT_MODE) return;

  // The renderer always gets it (transient toast / future inbox).
  safeSend('notifications:event', event);

  // Native OS notification + dock badge only when the user isn't looking, so a
  // focused window doesn't double up with the in-app toast (and the chat's own
  // permission dialog). Honors the OS toggle and platform support.
  if (prefs.os && !windowFocused() && Notification.isSupported()) {
    const n = new Notification({ title: event.title, body: event.body ?? '' });
    n.on('click', focusMainWindow);
    n.show();
    badgeCount++;
    refreshBadge();
  }
}

// Feed a fresh registry snapshot through the diff and emit any transitions.
function notifyFromRegistry(sessions: Awaited<ReturnType<typeof readActiveSessions>>): void {
  const events = diffRegistry(sessions, registryDiffState, { now: Date.now, mkId: randomUUID });
  for (const e of events) emitNotification(e);
}

// Build a chat-source notification. cwd is supplied by the caller (the live
// session's working dir) so the renderer can offer "Open session". Suppressed
// when the window is focused: the in-app chat already shows the permission dialog
// / inline error, so a toast there would just duplicate it. Notifications earn
// their keep when the user has tabbed away.
function emitChatNotification(
  kind: NotificationKind,
  cwd: string,
  sessionId: string,
  title: string,
  body?: string
): void {
  if (windowFocused()) return;
  emitNotification({
    id: randomUUID(),
    kind,
    sessionId,
    cwd,
    title,
    body,
    createdAt: Date.now(),
    source: 'chat',
  });
}

// Set a Content Security Policy on every response so the renderer (which renders
// untrusted local Markdown/highlight content) has a second line of defense.
// Applied via onHeadersReceived so it covers both the file:// build and the dev server.
// `style-src 'unsafe-inline'` is required by Tailwind; Google Fonts (CSS + woff2) are
// allowlisted because index.css pulls them via @import. In dev, Vite's HMR needs
// 'unsafe-inline'/'unsafe-eval' and a websocket connection.
function setupContentSecurityPolicy() {
  const isDev = !app.isPackaged;
  const directives = [
    "default-src 'self'",
    isDev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data:",
    isDev ? "connect-src 'self' ws://localhost:5173 http://localhost:5173" : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-src 'none'",
  ];
  const policy = directives.join('; ');

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [policy],
      },
    });
  });
}

function createWindow() {
  const isDev = !app.isPackaged;
  // macOS legge l'.icns; Windows/Linux la taskbar vuole un PNG. Su Windows usiamo
  // la variante a sfondo trasparente, altrove quella con sfondo.
  const iconFile =
    process.platform === 'darwin'
      ? 'assets/icon4.icns'
      : process.platform === 'win32'
        ? 'assets/icon-win.png'
        : 'assets/icon.png';
  const iconPath = isDev ? join(__dirname, '..', iconFile) : join(app.getAppPath(), iconFile);

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#f6f4ef',
    icon: iconPath,
    // Su Windows/Linux la menu bar nativa (File/Edit/…) non ha senso: l'app non
    // la usa e su macOS vive nella system bar. La nascondiamo (Alt non la mostra
    // perché viene anche rimossa via Menu.setApplicationMenu(null) all'avvio).
    autoHideMenuBar: true,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Focusing the window means the user is back: clear the notifications' count
  // on the dock badge (the waits stay until answered) and stop a taskbar flash.
  mainWindow.on('focus', () => {
    clearBadge();
    if (process.platform !== 'darwin') mainWindow?.flashFrame(false);
  });
  // A (re)load starts a renderer that has said nothing yet about its tabs.
  mainWindow.webContents.on('did-start-loading', resetStatus);

  // Open external links (window.open from Markdown) in the system browser, deny in-app windows
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Block navigation away from the app origin
  const appOrigin = isDev ? 'http://localhost:5173' : 'file://';
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(appOrigin)) {
      event.preventDefault();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        shell.openExternal(url);
      }
    }
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(join(__dirname, '../dist/index.html'));
  }
}

// IPC Handlers
ipcMain.handle(
  'memory:listProjects',
  async (): Promise<IpcResult<Array<{ hash: string; realPath: string }>>> => {
    try {
      const hashes = await listProjectsWithMemory(PROJECTS_DIR);
      const projects = hashes.map(hash => ({
        hash,
        realPath: resolveRealPath(PROJECTS_DIR, hash),
      }));
      return ok(projects);
    } catch (e) {
      return err(e);
    }
  }
);

ipcMain.handle('memory:getProject', async (_event, hash: string) => {
  try {
    const projectPath = projectDir(hash);
    const realPath = resolveRealPath(PROJECTS_DIR, hash);
    const md = await readMemory(projectPath, realPath);
    return ok(serializeMemoryData(md));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('cost:getSummary', async () => {
  try {
    const data = await calculateCostSummary(PROJECTS_DIR);
    return ok(data);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('cost:getPricingMeta', async () => {
  try {
    return ok(getPricingMeta());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('cost:getByProject', async (_event, hash: string) => {
  try {
    const projectPath = projectDir(hash);
    const { usage, sessionCount, cost } = await getProjectUsage(projectPath);
    const result = {
      project: hash,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      cost,
      sessionsCount: sessionCount,
    };
    return ok(result);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('claudeMd:getGlobal', async () => {
  try {
    return ok(await readGlobalClaudeMd(CLAUDE_DIR));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('claudeMd:getHierarchy', async (_event, realPath: string) => {
  try {
    return ok(await getClaudeMdHierarchy(realPath));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('claudeMd:writeGlobal', async (_event, content: string) => {
  try {
    writeClaudeMdFile(join(CLAUDE_DIR, 'CLAUDE.md'), content);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('claudeMd:writeFile', async (_event, filePath: string, content: string) => {
  try {
    const safePath = assertSafeWritePath(filePath, { allowedBasenames: CLAUDE_MD_BASENAMES });
    writeClaudeMdFile(safePath, content);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('markdownFile:write', async (_event, filePath: string, content: string) => {
  try {
    const fs = require('fs') as typeof import('fs');
    const safePath = assertSafeWritePath(filePath, {
      requireUnderHome: true,
      markdownEntityScope: true,
    });
    const dir = require('path').dirname(safePath) as string;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(safePath, content, 'utf-8');
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle(
  'markdownFile:delete',
  async (_event, filePath: string, opts?: { pruneEmptyDir?: boolean }) => {
    try {
      const fs = require('fs') as typeof import('fs');
      const path = require('path') as typeof import('path');
      const safePath = assertSafeWritePath(filePath, {
        requireUnderHome: true,
        markdownEntityScope: true,
      });
      if (fs.existsSync(safePath)) fs.rmSync(safePath);
      // Per le skill (skills/<name>/SKILL.md) rimuovi la cartella contenitore se resta vuota.
      // Guard: prune solo una sottocartella di skills/ (basename del parent === 'skills'),
      // mai una root come la home o CLAUDE_DIR se per qualche motivo il .md vi stesse dentro.
      if (opts?.pruneEmptyDir) {
        const dir = path.dirname(safePath);
        const parent = path.dirname(dir);
        const prunable = path.basename(parent) === 'skills' || path.basename(parent) === 'agents';
        if (prunable && fs.existsSync(dir) && fs.readdirSync(dir).length === 0)
          fs.rmSync(dir, { recursive: false });
      }
      return ok(null);
    } catch (e) {
      return err(e);
    }
  }
);

// Resolve `<dirname(skillPath)>/<relPath>` and confine it to the skill directory.
// `skillPath` is the skill's SKILL.md absolute path (from the Skill object).
function resolveSkillFile(skillPath: string, relPath: string): string {
  const path = require('path') as typeof import('path');
  if (!relPath || typeof relPath !== 'string' || path.isAbsolute(relPath))
    throw new Error('Invalid relative path');
  const skillDir = path.dirname(skillPath);
  const target = path.resolve(skillDir, relPath);
  return assertSafeWritePath(target, {
    requireUnderHome: true,
    requireUnder: skillDir,
    allowAnyExtension: true,
  });
}

ipcMain.handle('skills:readFile', async (_event, skillPath: string, relPath: string) => {
  try {
    const safePath = resolveSkillFile(skillPath, relPath);
    return ok(await readTextFile(safePath));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle(
  'skills:writeFile',
  async (_event, skillPath: string, relPath: string, content: string) => {
    try {
      const fs = require('fs') as typeof import('fs');
      const safePath = resolveSkillFile(skillPath, relPath);
      fs.writeFileSync(safePath, content, 'utf-8');
      return ok(null);
    } catch (e) {
      return err(e);
    }
  }
);

ipcMain.handle('skills:openFile', async (_event, skillPath: string, relPath: string) => {
  try {
    const safePath = resolveSkillFile(skillPath, relPath);
    const error = await shell.openPath(safePath);
    if (error) throw new Error(error);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('claudeMd:deleteGlobal', async () => {
  try {
    const fs = require('fs') as typeof import('fs');
    const target = join(CLAUDE_DIR, 'CLAUDE.md');
    if (fs.existsSync(target)) fs.rmSync(target);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('claudeMd:deleteFile', async (_event, filePath: string) => {
  try {
    const fs = require('fs') as typeof import('fs');
    const safePath = assertSafeWritePath(filePath, { allowedBasenames: CLAUDE_MD_BASENAMES });
    if (fs.existsSync(safePath)) fs.rmSync(safePath);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('export:markdown', async (_event, defaultFilename: string, content: string) => {
  try {
    if (typeof content !== 'string') throw new Error('Missing markdown content');
    const chosen = await chooseExportPath(defaultFilename, '.md', [
      { name: 'Markdown', extensions: ['md'] },
    ]);
    if (chosen.canceled || !chosen.filePath) return ok(chosen);
    writeFileSync(chosen.filePath, content, 'utf-8');
    return ok(chosen);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('export:pdf', async (_event, defaultFilename: string, html: string) => {
  let printWindow: BrowserWindow | null = null;
  let tempDir: string | null = null;

  try {
    if (typeof html !== 'string' || !html.trim()) throw new Error('Missing HTML content');
    const chosen = await chooseExportPath(defaultFilename, '.pdf', [
      { name: 'PDF', extensions: ['pdf'] },
    ]);
    if (chosen.canceled || !chosen.filePath) return ok(chosen);

    tempDir = mkdtempSync(join(os.tmpdir(), 'claudelens-export-'));
    const htmlPath = join(tempDir, 'export.html');
    writeFileSync(htmlPath, html, 'utf-8');

    printWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    await printWindow.loadFile(htmlPath);
    // The export document loads the app's reading fonts (Inter / JetBrains
    // Mono) from the network; print only once they've resolved (or failed —
    // fonts.ready settles either way, and the stacks have system fallbacks).
    await printWindow.webContents.executeJavaScript('document.fonts.ready.then(() => true)', true);
    const pdf = await printWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
    });

    writeFileSync(chosen.filePath, pdf);
    return ok(chosen);
  } catch (e) {
    return err(e);
  } finally {
    if (printWindow && !printWindow.isDestroyed()) printWindow.close();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
});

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
ipcMain.handle('prefs:getAll', async () => {
  try {
    return ok(readPrefs());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('prefs:set', async (_event, key: string, value: unknown) => {
  try {
    setPref(key, value);
    return ok(true);
  } catch (e) {
    return err(e);
  }
});

// Clear the notification dock badge (renderer calls this when the user dismisses
// a toast / acts on a notification while the window is already up).
ipcMain.handle('notifications:clearBadge', async () => {
  try {
    clearBadge();
    return ok(true);
  } catch (e) {
    return err(e);
  }
});

// The open sessions as the tabs show them, for the menu bar and the Dock; null
// (the preference off, no session open) clears both. Checked before use: a
// shape the renderer never sends is an error, and the surfaces keep what they had.
ipcMain.handle('notifications:setStatus', async (_event, input: unknown) => {
  try {
    applyStatus(parseStatusSummary(input));
    return ok(true);
  } catch (e) {
    return err(e);
  }
});

// Anonymous usage telemetry (Aptabase) opt-out toggle — see modules/telemetry.ts.
ipcMain.handle('telemetry:isEnabled', async () => {
  try {
    return ok(isTelemetryEnabled());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('telemetry:setEnabled', async (_event, value: boolean) => {
  try {
    setTelemetryEnabled(value === true);
    return ok(true);
  } catch (e) {
    return err(e);
  }
});

// Anonymous feature-usage events fired from the renderer (view opened, chat
// started, export done, …). Defense-in-depth sanitizer: only a well-formed
// event name and flat string/number props survive, and strings are capped — so
// even a buggy/compromised renderer can't smuggle session content, paths, or
// other sensitive data into telemetry. `track()` itself is still opt-out gated.
ipcMain.handle('telemetry:track', async (_event, name: unknown, props: unknown) => {
  try {
    if (typeof name !== 'string' || !/^[a-z0-9_]{1,40}$/i.test(name)) return ok(false);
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
    return ok(true);
  } catch (e) {
    return err(e);
  }
});

// Renderer-side crashes (React render errors, window `error`/`unhandledrejection`).
// The renderer sends the three raw fields; the scrubbing that strips paths,
// usernames and project names happens main-side in `trackError`, so it applies
// no matter which side reported the error.
ipcMain.handle(
  'telemetry:trackError',
  async (_event, payload: unknown, kind: unknown, severity: unknown) => {
    try {
      if (!payload || typeof payload !== 'object') return ok(false);
      const p = payload as { name?: unknown; message?: unknown; stack?: unknown };
      if (typeof p.message !== 'string') return ok(false);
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
      return ok(true);
    } catch (e) {
      return err(e);
    }
  }
);

// Update check against the GitHub releases API — see modules/update-checker.ts.
// No auto-download/install (the app ships unsigned, macOS would quarantine a
// silently swapped bundle); the renderer shows a notice linking to the release.
// Screenshot mode stays offline and banner-free, like telemetry.
ipcMain.handle('updates:check', async () => {
  try {
    if (process.env.SCREENSHOT_MODE) {
      const v = app.getVersion();
      return ok({
        currentVersion: v,
        latestVersion: v,
        updateAvailable: false,
        releaseName: null,
        releaseUrl: RELEASES_PAGE_URL,
        publishedAt: null,
      });
    }
    return ok(await checkForUpdates(app.getVersion()));
  } catch (e) {
    return err(e);
  }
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
ipcMain.handle('config:getEffective', async (_event, cwd?: string) => {
  try {
    return ok(await readEffectiveConfig(cwd));
  } catch (e) {
    return err(e);
  }
});

// The store belongs to ClaudeLens; historical transcripts stay read-only.
const PLAYBOOK_DIR = join(claudelensDir(), 'playbook');
const playbookHandlers: Record<string, (...args: unknown[]) => Promise<unknown>> = {
  getTemplates: async hash => (await readPlaybook(PLAYBOOK_DIR, hash)).templates,
  getCandidates: hash => scanPromptCandidates(PROJECTS_DIR, PLAYBOOK_DIR, hash),
  create: (hash, input) => createPromptTemplate(PLAYBOOK_DIR, hash, input),
  promote: (hash, input) => createPromptTemplate(PLAYBOOK_DIR, hash, input),
  update: (hash, id, input) => updatePromptTemplate(PLAYBOOK_DIR, hash, id, input),
  delete: (hash, id) => deletePromptTemplate(PLAYBOOK_DIR, hash, id),
  dismiss: (hash, text) => dismissPrompt(PLAYBOOK_DIR, hash, text),
};
for (const [name, handler] of Object.entries(playbookHandlers)) {
  ipcMain.handle(`playbook:${name}`, async (_event, ...args: unknown[]) => {
    try {
      return ok(await handler(...args));
    } catch (error) {
      return err(error);
    }
  });
}

// The session scratchpad: ClaudeLens's own state, one Markdown file per session.
const NOTES_DIR = join(claudelensDir(), 'notes');
ipcMain.handle('notes:get', async (_event, sessionId: string) => {
  try {
    return ok(await readSessionNotes(NOTES_DIR, sessionId));
  } catch (e) {
    return err(e);
  }
});
ipcMain.handle('notes:save', async (_event, sessionId: string, text: string) => {
  try {
    return ok(await writeSessionNotes(NOTES_DIR, sessionId, text));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('sessions:listByProject', async (_event, hash: string) => {
  try {
    const projectPath = projectDir(hash);
    const sessions = await getSessionList(projectPath);
    return ok(sessions);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('memory:createTopic', async (_event, hash: string, input: TopicInput) => {
  try {
    const memoryDir = join(projectDir(hash), 'memory');
    const filename = createTopic(memoryDir, input);
    return ok({ filename });
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle(
  'memory:updateTopic',
  async (_event, hash: string, filename: string, input: TopicInput) => {
    try {
      assertValidFilename(filename);
      const memoryDir = join(projectDir(hash), 'memory');
      updateTopic(memoryDir, filename, input);
      return ok(null);
    } catch (e) {
      return err(e);
    }
  }
);

ipcMain.handle('memory:deleteTopic', async (_event, hash: string, filename: string) => {
  try {
    assertValidFilename(filename);
    const memoryDir = join(projectDir(hash), 'memory');
    deleteTopic(memoryDir, filename);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

// Where a session's files live, for the SDK-backed readers. `projectDir` lets
// them fingerprint the transcript (mtime+size) and skip a re-read when nothing
// changed; `cwd` is the SDK's `dir` hint, which spares it a scan of every
// project dir in ~/.claude. NB `dir` wants the project's REAL cwd, not
// ~/.claude/projects/<hash> — hence resolveRealPath. `projectDir(hash)` also
// validates the hash.
function sessionSource(hash: string): SessionSource {
  return { projectDir: projectDir(hash), cwd: resolveRealPath(PROJECTS_DIR, hash) };
}

ipcMain.handle('sessions:getChat', async (_event, hash: string, filename: string) => {
  try {
    assertValidFilename(filename);
    // POC: lo storico è letto ESCLUSIVAMENTE via Agent SDK (getSessionMessages).
    // NB: tronca alla compaction (perde la storia pre-`/compact`).
    const sessionId = filename.replace(/\.jsonl$/, '');
    const messages = await readChatSessionViaSdk(sessionId, sessionSource(hash));
    return ok(messages);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('sessions:getSubagents', async (_event, hash: string, filename: string) => {
  try {
    assertValidFilename(filename);
    // POC: metadati sub-agenti via SDK (listSubagents + getSubagentMessages).
    const sessionId = filename.replace(/\.jsonl$/, '');
    const metas = await readSessionSubagentsViaSdk(sessionId, sessionSource(hash));
    return ok(metas);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle(
  'sessions:getSubagentTranscript',
  async (_event, hash: string, filename: string, agentId: string) => {
    try {
      assertValidFilename(filename);
      // POC: transcript sub-agente via SDK (getSubagentMessages).
      const sessionId = filename.replace(/\.jsonl$/, '');
      const messages = await readSubagentTranscriptViaSdk(sessionId, agentId, sessionSource(hash));
      return ok(messages);
    } catch (e) {
      return err(e);
    }
  }
);

ipcMain.handle('sessions:getArtifacts', async (_event, hash: string, filename: string) => {
  try {
    assertValidFilename(filename);
    const projectPath = projectDir(hash);
    const artifacts = await getSessionArtifacts(projectPath, TASKS_DIR, filename);
    return ok(artifacts);
  } catch (e) {
    return err(e);
  }
});

// Full-text search across the transcripts on disk (`modules/session-search.ts`).
// The renderer supplies the query; everything that becomes a path is derived
// here — `projectHash` is validated the same way every other project-scoped
// handler validates it, and the roots are this process' own constants, so no
// caller-supplied path reaches the filesystem.
//
// `resolveProjectPathForPlan` is reused deliberately: it is the resolver that
// answers "the project's real cwd, or nothing" rather than handing back the
// lossy inversion of the folder name. A search result names the project it
// found; naming it with a guess is the mistake #224 was made of.
ipcMain.handle('search:conversations', async (_event, request: unknown) => {
  try {
    const req = (request && typeof request === 'object' ? request : {}) as SearchRequest;
    if (req.projectHash !== undefined) assertValidHash(req.projectHash);
    const outcome = await searchSessions(
      PROJECTS_DIR,
      req,
      hash => resolveProjectPathForPlan(hash) ?? undefined
    );
    return ok(outcome);
  } catch (e) {
    return err(e);
  }
});

// ── exchange:* — the conversation a message between sessions belongs to ─────
//
// Joins the two halves of a `SendMessage` on `msg_id` across every transcript
// on disk (`modules/session-exchange.ts`, #280). Cross-project by construction,
// and answered in the main process for the reason search is: the transcripts
// stay here, and only the resolved exchange crosses IPC. The request names a
// session and a message id and reaches no filesystem path of its own.
ipcMain.handle('exchange:get', async (_event, request: unknown) => {
  try {
    const req = (request && typeof request === 'object' ? request : {}) as Partial<ExchangeRequest>;
    if (typeof req.sessionId !== 'string' || !req.sessionId) throw new Error('sessionId required');
    if (typeof req.msgId !== 'string' || !req.msgId) throw new Error('msgId required');
    const outcome = await readExchange(
      PROJECTS_DIR,
      { sessionId: req.sessionId, msgId: req.msgId },
      hash => resolveProjectPathForPlan(hash) ?? undefined
    );
    return ok(outcome);
  } catch (e) {
    return err(e);
  }
});

// ── vault:* — the `[[wikilinks]]` Claude writes into a conversation ──────────
//
// Resolution stays in the main process because the answer is small and the
// question would be huge: the renderer asks about the handful of names one
// message cites, never for a listing of the project (the why is in
// `modules/vault-index.ts`). `root` is the project's real cwd, which the chat
// view already holds; every path that reaches the filesystem is rebuilt from
// the index under that root, never taken from the renderer's string.
const MAX_VAULT_TARGETS = 64;

ipcMain.handle('vault:resolveLinks', async (_event, root: unknown, targets: unknown) => {
  try {
    if (typeof root !== 'string' || !root) throw new Error('Missing project root');
    if (!Array.isArray(targets)) throw new Error('targets must be an array');
    const names = targets
      .filter((t): t is string => typeof t === 'string')
      .slice(0, MAX_VAULT_TARGETS);
    return ok<VaultLinkAnswer[]>(resolveVaultLinks(root, names));
  } catch (e) {
    return err(e);
  }
});

// Opening is deliberately the OS' job: the citations are PDFs as often as they
// are notes, and the app that already knows how to show one is the one the user
// picked. The `rel` came from `vault:resolveLinks`, and is re-resolved and
// re-contained anyway — a handler that trusts its own earlier answer is a
// handler that trusts the renderer.
ipcMain.handle('vault:openFile', async (_event, root: unknown, rel: unknown) => {
  try {
    if (typeof root !== 'string') throw new Error('Missing project root');
    if (typeof rel !== 'string') throw new Error('Missing file path');
    const failure = await shell.openPath(resolveVaultFile(root, rel));
    if (failure) throw new Error(failure);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

// The project file explorer: one directory level, and one file as text. The
// root must be a project the registry knows and `rel` must stay under it (see
// `project-files.ts`), and neither writes. An image is read through `images:read`, opening a file in its
// own app through `vault:openFile` — the explorer adds no third read path.
const assertProjectRoot = createProjectRootGuard(discoverKnownProjectPaths);

ipcMain.handle('files:listDir', async (_event, root: unknown, rel: unknown) => {
  try {
    if (typeof root !== 'string' || !root) throw new Error('Missing project root');
    if (typeof rel !== 'string') throw new Error('Missing directory path');
    assertProjectRoot(root);
    return ok(await listProjectDir(root, rel));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('files:readText', async (_event, root: unknown, rel: unknown) => {
  try {
    if (typeof root !== 'string' || !root) throw new Error('Missing project root');
    if (typeof rel !== 'string') throw new Error('Missing file path');
    assertProjectRoot(root);
    return ok(await readProjectFile(root, rel));
  } catch (e) {
    return err(e);
  }
});

// An image a message links by path, as a `data:` URI the CSP lets the renderer
// draw. Contained to the home, the temp dirs (Claude Code's scratchpad lives
// in `/private/tmp/claude-<uid>/…`) and the project root the chat is open on;
// the bytes are sniffed, so only a raster image ever comes back — see the
// module for why each fence is there.
ipcMain.handle('images:read', async (_event, filePath: unknown, root: unknown) => {
  try {
    if (typeof filePath !== 'string' || !filePath) throw new Error('Missing file path');
    const bases = [os.homedir(), os.tmpdir(), '/tmp'];
    if (typeof root === 'string' && root) bases.push(root);
    return ok<LocalImageAnswer>(await readLocalImage(filePath, bases));
  } catch (e) {
    return err(e);
  }
});

// The renderer sends what it showed: each selected path, and which of them the
// dialog presented as `locked`. `required` is what makes the answer meaningful —
// a delete that leaves the transcript behind is a failure, and without the flag
// this handler had no way to say so.
ipcMain.handle('sessions:deleteSession', async (_event, requests: unknown) => {
  try {
    if (!Array.isArray(requests)) throw new Error('requests must be an array');
    const parsed = requests.map(r => {
      const item = r as { path?: unknown; required?: unknown };
      if (typeof item?.path !== 'string') throw new Error('each request needs a string path');
      return { path: item.path, required: item.required === true };
    });
    return ok(deleteSessionArtifacts(parsed, CLAUDE_DIR));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('tasks:getByProject', async (_event, hash: string) => {
  try {
    const projectPath = projectDir(hash);
    const groups = await getProjectTasks(projectPath, TASKS_DIR);
    return ok(groups);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('plans:getByProject', async (_event, hash: string) => {
  try {
    const projectPath = projectDir(hash);
    const groups = await getProjectPlans(projectPath);
    return ok(groups);
  } catch (e) {
    return err(e);
  }
});

// Senza hash: "non collegato" è vero rispetto all'intera installazione, non al
// progetto aperto (la cartella dei piani è globale).
ipcMain.handle('plans:getUnlinked', async () => {
  try {
    return ok(await getUnlinkedPlans(PROJECTS_DIR));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('workflows:getByProject', async (_event, hash: string) => {
  try {
    const projectPath = projectDir(hash);
    const groups = await getProjectWorkflows(projectPath);
    return ok(groups);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle(
  'workflows:getRun',
  async (_event, hash: string, sessionId: string, runId: string) => {
    try {
      const projectPath = projectDir(hash);
      const run = await getWorkflowRun(projectPath, sessionId, runId);
      return ok(run);
    } catch (e) {
      return err(e);
    }
  }
);

ipcMain.handle('teams:getByProject', async (_event, hash: string) => {
  try {
    const projectPath = projectDir(hash);
    const teams = await getProjectTeams(projectPath);
    return ok(teams);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('teams:getDetail', async (_event, hash: string, teamName: string) => {
  try {
    const projectPath = projectDir(hash);
    const detail = await getTeamDetail(projectPath, teamName);
    return ok(detail);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('rules:getByProject', async (_event, realPath: string) => {
  try {
    const rules = await readProjectRules(realPath);
    return ok(rules);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('skills:getGlobal', async () => {
  try {
    return ok(await getGlobalSkills());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('skills:getAll', async (_event, realPath: string) => {
  try {
    return ok(await getAllSkills(realPath));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('agents:getGlobal', async () => {
  try {
    return ok(await getGlobalAgents());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('agents:getByProject', async (_event, realPath: string) => {
  try {
    return ok(await getProjectAgents(realPath));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('plugins:getAll', async () => {
  try {
    return ok(await getInstalledPlugins());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('studio:getAll', async () => {
  try {
    return ok(await getStudioLibrary());
  } catch (e) {
    return err(e);
  }
});

// Un projectPath arriva dal renderer: accetta solo i cwd scoperti dal registro
// progetti (con una .claude/workflows/), mai path arbitrari.
function checkedStudioProjectPath(projectPath?: string): string | undefined {
  if (projectPath === undefined || projectPath === null) return undefined;
  if (typeof projectPath !== 'string' || !isKnownProjectPath(projectPath)) {
    throw new Error(`Unknown project path "${projectPath}".`);
  }
  return projectPath;
}

ipcMain.handle('studio:get', async (_event, name: string, projectPath?: string) => {
  try {
    // Global agents feed the design-time "unknown agent" check (warnings only:
    // at runtime the registry also includes the project agents of wherever the
    // workflow is launched).
    const agents = await getGlobalAgents();
    const detail = await getBlueprintDetail(
      name,
      agents.map(a => a.name),
      checkedStudioProjectPath(projectPath)
    );
    return detail ? ok(detail) : err(`Blueprint "${name}" not found`);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('studio:create', async (_event, input: Blueprint) => {
  try {
    return ok(await createStudioBlueprint(input));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle(
  'studio:save',
  async (
    _event,
    input: Blueprint,
    fileName?: string,
    projectPath?: string,
    expectedSource?: string
  ) => {
    try {
      return ok(
        await saveBlueprint(input, fileName, checkedStudioProjectPath(projectPath), expectedSource)
      );
    } catch (e) {
      return err(e);
    }
  }
);

ipcMain.handle(
  'studio:delete',
  async (_event, name: string, alsoScript?: boolean, projectPath?: string) => {
    try {
      deleteBlueprint(name, alsoScript === true, checkedStudioProjectPath(projectPath));
      return ok(null);
    } catch (e) {
      return err(e);
    }
  }
);

ipcMain.handle(
  'studio:writeScript',
  async (
    _event,
    fileName: string,
    content: string,
    projectPath?: string,
    expectedSource?: string
  ) => {
    try {
      return ok(
        await writeNativeScript(
          fileName,
          content,
          checkedStudioProjectPath(projectPath),
          expectedSource
        )
      );
    } catch (e) {
      return err(e);
    }
  }
);

// In-memory compile+validate of an unsaved draft: feeds the editor's live
// "compiles to" panel and checks bar without touching disk.
ipcMain.handle('studio:preview', async (_event, input: Blueprint) => {
  try {
    const agents = await getGlobalAgents();
    return ok({
      script: compileBlueprint(input),
      issues: validateBlueprint(input, { agentTypes: agents.map(a => a.name) }),
    });
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('skills:create', async (_event, input: SkillInput, projectPath?: string) => {
  try {
    const filePath = createSkill(input, projectPath);
    return ok({ filePath });
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('agents:create', async (_event, input: AgentInput, projectPath?: string) => {
  try {
    const filePath = createAgent(input, projectPath);
    return ok({ filePath });
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle(
  'agents:dispatchBg',
  async (_event, cwd: string, prompt: string, name?: string, agent?: string, model?: string) => {
    try {
      const { existsSync, statSync } = await import('fs');
      if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
        return err(
          `Project directory not found on disk: ${cwd}. The project may have been moved or deleted.`
        );
      }

      // Argv validato + prompt dietro `--`, così un valore che inizia con `-`
      // non può iniettare flag nella CLI (issue #90).
      const args = buildDispatchBgArgs({ prompt, name, agent, model });

      await execClaude(args, { cwd, env: claudeEnv() });

      return ok(null);
    } catch (e: any) {
      if (e?.code === 'ENOENT') {
        return err(`'claude' CLI not found in PATH, or working directory missing (${cwd}).`);
      }
      return err(e.stderr || e.message || String(e));
    }
  }
);

ipcMain.handle('agents:deleteBg', async (_event, id: string) => {
  return runClaudeCommand(['rm', id]);
});

ipcMain.handle('agents:stopBg', async (_event, id: string) => {
  return runClaudeCommand(['stop', id]);
});

ipcMain.handle('agents:respawnBg', async (_event, id: string) => {
  return runClaudeCommand(['respawn', id]);
});

ipcMain.handle('agents:attachBg', async (_event, cwd: string, id: string) => {
  try {
    openInTerminal(cwd || os.homedir(), `claude attach ${id}`);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

async function runClaudeCommand(args: string[]): Promise<IpcResult<string>> {
  try {
    const { stdout } = await execClaude(args, {
      env: claudeEnv(),
      maxBuffer: 4 * 1024 * 1024,
    });
    return ok(stdout);
  } catch (e: any) {
    if (e?.code === 'ENOENT') return err(`'claude' CLI not found in PATH.`);
    return err(e.stderr || e.message || String(e));
  }
}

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

// Names the `projects/<hash>` folders a purge plan would delete — the rows that
// tell the user WHICH projects are going, and the count the guard refuses on.
//
// `resolveRealPath` never fails: when no transcript yields a cwd it falls back to
// `hashToPath`, which is lossy (`/` and `.` both collapse to `-`, so the inverse
// is a guess). `hasResolvedCwd` is what separates the two, and here the
// difference matters more than anywhere else: a guessed path would put a
// plausible, possibly wrong project name on a row in a deletion dialog. Unnamed
// is honest; misnamed is what #224 was.
function resolveProjectPathForPlan(hash: string): string | null {
  const path = resolveRealPath(PROJECTS_DIR, hash);
  return hasResolvedCwd(hash) ? path : null;
}

function purgeError(e: any): IpcResult<never> {
  if (e?.code === 'ENOENT') {
    return err(
      `'claude' CLI not found in PATH. ClaudeLens delegates project deletion to \`claude project purge\`.`
    );
  }
  return err(e?.stderr || e?.message || String(e));
}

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

ipcMain.handle('projects:detectDuplicates', async () => {
  try {
    return ok(detectDuplicateProjects(PROJECTS_DIR));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('mcp:getGlobal', async () => {
  try {
    return ok(await getGlobalMcp());
  } catch (e) {
    return err(e);
  }
});

let currentAiProcess: ChildProcess | null = null;

ipcMain.handle(
  'ai:run',
  async (event, instruction: string, inputContent: string, projectPath: string) => {
    if (currentAiProcess) {
      currentAiProcess.kill();
      currentAiProcess = null;
    }

    const { existsSync, statSync } = await import('fs');
    if (!projectPath || !existsSync(projectPath) || !statSync(projectPath).isDirectory()) {
      return err(
        `Project directory not found on disk: ${projectPath}. The project may have been moved or deleted.`
      );
    }

    return new Promise<IpcResult<null>>(resolve => {
      // Guard every stream send: closing the window mid-run tears down the
      // webContents, and an unguarded `event.sender.send` then throws in main
      // (the process keeps streaming after the renderer is gone). Mirrors the
      // `send` guard in `launchSession` and the live-monitor watch.
      const send = (channel: string, ...args: unknown[]) => {
        if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
      };
      // execFile-style: nessuna shell, l'istruzione passa come positional
      // isolato dietro `--` — un'istruzione che inizia con `-` non può
      // iniettare flag (issue #90; cfr. agents:dispatchBg).
      const args = buildAiRunArgs(instruction);
      const proc = spawnClaude(args, {
        cwd: projectPath,
        env: claudeEnv(),
      });
      currentAiProcess = proc;

      if (inputContent) {
        proc.stdin?.write(inputContent);
      }
      proc.stdin?.end();

      proc.stdout?.on('data', (chunk: Buffer) => {
        send('ai:chunk', chunk.toString());
      });

      proc.stderr?.on('data', (chunk: Buffer) => {
        send('ai:error', chunk.toString());
      });

      proc.on('close', code => {
        currentAiProcess = null;
        if (code === 0 || code === null) {
          send('ai:done');
          resolve(ok(null));
        } else {
          send('ai:done');
          resolve(err(new Error(`Processo terminato con codice ${code}`)));
        }
      });

      proc.on('error', e => {
        currentAiProcess = null;
        const msg =
          (e as NodeJS.ErrnoException).code === 'ENOENT'
            ? `'claude' CLI not found in PATH.`
            : e.message;
        send('ai:error', msg);
        send('ai:done');
        resolve(err(new Error(msg)));
      });
    });
  }
);

ipcMain.handle('ai:stop', async () => {
  if (currentAiProcess) {
    currentAiProcess.kill();
    currentAiProcess = null;
  }
  return ok(null);
});

// Notes AI: one tool-less turn over a session's transcript (modules/ai-insights.ts).
// The renderer sends the session id and the action; everything else is read here.
ipcMain.handle('ai:insight', async (_event, sessionId: unknown, kind: unknown) => {
  try {
    return ok(
      await runInsight(sessionId, kind, {
        query: sdkQuery,
        projectsDir: PROJECTS_DIR,
        readSettings: () => normalizeAiSettings(readPrefs()[AI_SETTINGS_KEY]),
        env: claudeEnv(),
        executable: () => sdkExecutableOption(),
      })
    );
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('ai:cancelInsight', async (_event, sessionId: unknown) => {
  cancelInsight(sessionId);
  return ok(null);
});

ipcMain.handle('ai:catalog', async () => {
  try {
    return ok(aiModelPrices());
  } catch (e) {
    return err(e);
  }
});

// ─── Chat composer (Agent SDK with in-app approvals) ──────────────────────────
// Runs chat turns through the official Agent SDK (`modules/chat-runner.ts`) rather
// than spawning `claude -p`. The SDK persists to the same
// `~/.claude/projects/<hash>/<id>.jsonl` the terminal reads, so a message sent
// from ClaudeLens stays interchangeable with one typed via `claude --resume <id>`.
// Crucially the SDK exposes `canUseTool`: when Claude wants a non-auto-approved
// tool the callback fires here, we forward it to the renderer
// (`sessions:permissionRequest`), the user picks Allow / Always / Deny, and the
// decision (`sessions:permissionResponse`) flows back to the SDK — the interactive
// terminal experience, inside the app. Assistant text still streams live over
// `sessions:chatChunk`; on `chatDone` the watcher refetch renders the full turn.
//
// Streaming input mode: one long-lived ChatSession per chat view drives a single
// persistent `query()`. A send pushes into the live session (its context stays
// warm) instead of opening a new query each turn; Stop interrupts the turn but
// keeps the session alive; leaving the view (`sessions:endChat`) disposes it.
// Only one session is alive at a time — starting/opening another supersedes it.
let currentChatSession: ChatSession | null = null;

// Pending tool-approval requests, keyed by the requestId sent to the renderer.
// Each entry answers the Promise that `canUseTool` returned to the SDK, and
// converts the renderer's decision with the options of ITS ask — which is where
// a suppressed "Always allow" is refused whatever the renderer sent.
const pendingPermissions = new Map<string, (d: PermissionDecision) => void>();

// Resume default: the session file records no permission mode, so we pick a
// faithful default. `default` means "ask every time" — now that the SDK can
// actually prompt in-app via canUseTool, this matches the live terminal chat
// rather than silently bypassing or blocking. Callers may override.
const RESUME_PERMISSION_MODE = 'default';

// Resolve every still-pending approval as a denial and clear the map. Used when a
// turn is stopped or superseded so the SDK never hangs on an unanswered request.
function denyAllPending(message: string): void {
  for (const resolve of pendingPermissions.values()) {
    resolve({ kind: 'deny', message });
  }
  pendingPermissions.clear();
}

// Builds the `canUseTool` callback: forwards each request to the renderer and
// returns a Promise the matching `sessions:permissionResponse` settles. Honors
// the per-call abort signal by resolving as a denial.
function makeCanUseTool(event: Electron.IpcMainInvokeEvent, cwd: string): CanUseTool {
  return (toolName, input, options) =>
    new Promise<PermissionResult>(resolve => {
      const requestId = randomUUID();
      // The turn is now blocked on the user. Surface a notification when the app
      // is in the background (no-op when focused — the dialog below is enough).
      // Only the first request of a burst notifies: parallel tool calls fire
      // several canUseTool at once, and the renderer queues them behind a single
      // dialog anyway — one OS notification per pending request would just spam.
      if (pendingPermissions.size === 0) {
        emitChatNotification(
          'needs-attention',
          cwd,
          currentChatSession?.sessionId ?? '',
          'Claude is waiting for your approval',
          options.title || options.displayName || toolName
        );
      }
      // A dedup-guarded resolver: the first of {user response, abort, supersede}
      // to fire wins, the rest are no-ops.
      const settle = (r: PermissionResult) => {
        if (!pendingPermissions.has(requestId)) return;
        pendingPermissions.delete(requestId);
        resolve(r);
      };
      pendingPermissions.set(requestId, d => settle(toPermissionResult(d, options)));

      options.signal.addEventListener('abort', () =>
        settle({ behavior: 'deny', message: 'Aborted.' })
      );

      event.sender.send(
        'sessions:permissionRequest',
        // canUseTool can only fire while its session is the live one (a
        // supersede denies its pending requests), so the current pointer is it.
        toPermissionRequest(
          requestId,
          currentChatSession?.sessionId ?? '',
          toolName,
          input,
          options
        )
      );
    });
}

// Create and start a persistent ChatSession, wiring its stream to the renderer.
// `onTurnEnd` maps to the existing `chatDone` event (the renderer treats it as
// "turn finished": re-enable composer + refetch) — the session itself lives on.
// `onClosed` clears the live reference only when *this* session is still current
// (identity, not session id, so a freshly-resumed session isn't cleared by the
// disposed one it replaced). Sends are guarded against a torn-down webContents,
// which matters now a session outlives a single turn.
function launchSession(event: Electron.IpcMainInvokeEvent, params: ChatSessionParams): ChatSession {
  const send = (channel: string, ...args: unknown[]) => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
  };
  // `onClosed` self-references `session` to clear the live pointer only when it's
  // still the current one. The arrow is lazy (fired async, long after the ctor
  // returns), so referencing `session` inside its own initializer is safe.
  // Every stream event is enveloped with the session id (see the envelope
  // types in shared/chat-types.ts), so the renderer can drop stale events from
  // a superseded session instead of trusting arrival order.
  const session: ChatSession = new ChatSession(params, {
    onStarted: id => send('sessions:chatStarted', id),
    onChunk: text => send('sessions:chatChunk', { sessionId: session.sessionId, text }),
    onToolActivity: activity =>
      send('sessions:chatToolActivity', { sessionId: session.sessionId, activity }),
    onMessage: message => send('sessions:chatMessage', { sessionId: session.sessionId, message }),
    onError: message => {
      send('sessions:chatError', { sessionId: session.sessionId, error: message });
      // Surface the failure as a notification when the app is backgrounded (the
      // composer shows it inline when focused, so emitChatNotification no-ops there).
      emitChatNotification('error', params.cwd, session.sessionId, 'A chat turn failed', message);
      // A turn that errors out leaves any tool-approval requests it raised
      // dangling — their canUseTool Promises never settle, leaking the resolvers
      // and risking a stale dialog next turn. Deny them so the SDK unblocks and
      // the renderer's queue clears.
      denyAllPending('The turn ended with an error.');
    },
    onTurnEnd: summary => send('sessions:chatDone', { sessionId: session.sessionId, summary }),
    onClosed: () => {
      // A deliberate teardown (endChat, supersede) clears or replaces the live
      // pointer before this fires. Reaching here with the pointer still intact
      // means the query died on its own (fatal stream error, CLI crash) — emit a
      // final `chatDone` so the renderer's composer doesn't stay stuck on "Stop"
      // with no turn ever ending.
      if (currentChatSession === session) {
        currentChatSession = null;
        send('sessions:chatDone', { sessionId: session.sessionId });
      }
    },
  });
  return session;
}

const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const;
type ChatPermissionMode = (typeof PERMISSION_MODES)[number];
function asPermissionMode(m?: string): ChatPermissionMode {
  return PERMISSION_MODES.includes(m as ChatPermissionMode)
    ? (m as ChatPermissionMode)
    : RESUME_PERMISSION_MODE;
}

// The id the renderer gave a prompt's bubble, which the SDK writes as the row's
// own. Only a UUID — the SDK's type for it — is passed on; anything else is
// dropped and the CLI mints the id, as it did before.
function promptUuid(uuid: unknown): string | undefined {
  return isValidSessionId(uuid) ? uuid : undefined;
}

// Continue an existing session: `resume: sessionId` (no fork) appends to the same
// transcript. Tool calls route through the in-app approval dialog via canUseTool.
ipcMain.handle(
  'sessions:sendMessage',
  async (
    event,
    realPath: string,
    sessionId: string,
    message: string,
    model?: string,
    permissionMode?: string,
    messageUuid?: string
  ) => {
    try {
      const { existsSync, statSync } = await import('fs');
      if (!realPath || !existsSync(realPath) || !statSync(realPath).isDirectory()) {
        return err(
          `Project directory not found on disk: ${realPath}. The project may have been moved or deleted.`
        );
      }
      if (!sessionId) return err(new Error('Missing session id.'));
      // Validate the id before handing it to the SDK as `resume` (it resolves the
      // transcript file path from it), mirroring the terminal:create handler.
      if (!isValidSessionId(sessionId)) return err(new Error('Invalid session id.'));
      if (typeof message !== 'string' || !message.trim()) {
        return err(new Error('Cannot send an empty message.'));
      }

      const mode = asPermissionMode(permissionMode);
      // Same transcript already live: push into the warm query (applying any
      // model/permission switch first) so the turn rides the persistent session.
      const live = currentChatSession;
      if (live && live.sessionId === sessionId) {
        try {
          await live.setModel(model);
          await live.setPermissionMode(mode);
        } catch {
          // The live session was disposed mid-switch (a concurrent endChat/stop/
          // supersede); fall through to resume a fresh one below.
        }
        // Re-check identity after the awaits: a concurrent teardown could have
        // disposed or replaced the session between them, and sending into a
        // torn-down query would silently drop the message.
        if (currentChatSession === live) {
          live.send(message, promptUuid(messageUuid));
          return ok(null);
        }
      }
      // No live session for this transcript (or it was just superseded): supersede
      // whatever's running and resume this one into a fresh persistent query.
      currentChatSession?.dispose();
      denyAllPending('Superseded by a new request.');
      currentChatSession = launchSession(event, {
        cwd: realPath,
        resume: sessionId,
        model,
        permissionMode: mode,
        canUseTool: makeCanUseTool(event, realPath),
        env: claudeEnv(),
      });
      currentChatSession.send(message, promptUuid(messageUuid));
      return ok(null);
    } catch (e) {
      return err(e);
    }
  }
);

// Start a brand-new session: we pre-generate the session id (`crypto.randomUUID`)
// and pass it as `sessionId`, so the new `~/.claude/projects/<hash>/<id>.jsonl` id
// is known up front. We emit `sessions:chatStarted` immediately (no race in the
// new-chat view), then run the turn — tool calls still flow through canUseTool.
ipcMain.handle(
  'sessions:startMessage',
  async (
    event,
    realPath: string,
    message: string,
    model?: string,
    permissionMode?: string,
    messageUuid?: string
  ) => {
    try {
      const { existsSync, statSync } = await import('fs');
      if (!realPath || !existsSync(realPath) || !statSync(realPath).isDirectory()) {
        return err(
          `Project directory not found on disk: ${realPath}. The project may have been moved or deleted.`
        );
      }
      if (typeof message !== 'string' || !message.trim()) {
        return err(new Error('Cannot send an empty message.'));
      }

      currentChatSession?.dispose();
      denyAllPending('Superseded by a new request.');

      const id = randomUUID();
      event.sender.send('sessions:chatStarted', id);

      currentChatSession = launchSession(event, {
        cwd: realPath,
        sessionId: id,
        model,
        permissionMode: asPermissionMode(permissionMode),
        canUseTool: makeCanUseTool(event, realPath),
        env: claudeEnv(),
      });
      currentChatSession.send(message, promptUuid(messageUuid));
      return ok(null);
    } catch (e) {
      return err(e);
    }
  }
);

// The renderer's verdict on a pending approval. Settling resolves the Promise the
// SDK's canUseTool is awaiting; an unknown requestId (already aborted) is a no-op.
ipcMain.handle(
  'sessions:permissionResponse',
  async (_event, requestId: string, decision: PermissionDecision) => {
    const resolve = pendingPermissions.get(requestId);
    if (resolve) resolve(decision);
    return ok(null);
  }
);

// Stop the in-flight turn with the SDK's native interrupt: the turn ends (the SDK
// emits a `result`, so the composer re-enables) but the session stays alive and
// warm — the user can keep chatting, unlike the old kill. Pending approvals are
// denied first so the interrupted turn never hangs on an unanswered one.
ipcMain.handle('sessions:stopMessage', async () => {
  denyAllPending('Stopped by the user.');
  try {
    await currentChatSession?.interrupt();
  } catch {
    // interrupt() can race the turn's natural end (query already closed); the
    // stop still achieved its goal, so don't reject the invoke over it.
  }
  return ok(null);
});

// Tear the persistent session down when the chat view unmounts (back, or switch
// session/project). Disposing aborts the query and closes the input generator;
// the next message in any view resumes from disk into a fresh session.
ipcMain.handle('sessions:endChat', async () => {
  currentChatSession?.dispose();
  currentChatSession = null;
  denyAllPending('Session closed.');
  return ok(null);
});

// A side question (`/btw`) on the live chat session — the same process, so the
// session's prompt cache is read rather than written again, and a turn in
// flight is no obstacle. Never a resume: a second process would re-write the
// whole context (see `side-question.ts`), so with no live session for this id
// the answer is an error that says so. `requestId` is the renderer's, so it can
// cancel what it asked; cancelling ends the question, never the session.
const sideQuestions = new Map<string, AbortController>();

ipcMain.handle(
  'sessions:sideQuestion',
  async (_event, sessionId: unknown, question: unknown, history: unknown, requestId: unknown) => {
    try {
      if (typeof requestId !== 'string' || !requestId) throw new Error('Missing request id');
      if (sideQuestions.has(requestId)) throw new Error('Request already running');
      const request = parseSideQuestionRequest(sessionId, question, history);
      const session = currentChatSession;
      if (!session || session.sessionId !== request.sessionId) {
        throw new Error(
          'No live chat for this session — send a message first, then ask with /btw.'
        );
      }
      const abort = new AbortController();
      sideQuestions.set(requestId, abort);
      try {
        return ok(await session.askSideQuestion(request.question, request.history, abort.signal));
      } finally {
        sideQuestions.delete(requestId);
      }
    } catch (e) {
      return err(e);
    }
  }
);

ipcMain.handle('sessions:cancelSideQuestion', async (_event, requestId: unknown) => {
  if (typeof requestId === 'string') sideQuestions.get(requestId)?.abort();
  return ok(null);
});

// ─── Embedded terminal IPC ────────────────────────────────────────────────────
//
// Runs the *interactive* `claude` CLI in a PTY (terminal-manager.ts) — the
// heavy-use path that bills against the subscription's usage limits, unlike the
// SDK chat above which draws from the separate Agent SDK monthly credit. The
// renderer's xterm is a dumb pipe: keystrokes down `terminal:write`, raw output
// up `terminal:data`, per-terminal id so views never cross streams.

ipcMain.handle(
  'terminal:create',
  async (
    event,
    opts: {
      cwd: string;
      resumeSessionId?: string;
      attachJobId?: string;
      cols?: number;
      rows?: number;
    }
  ) => {
    let releaseResume: (() => void) | undefined;
    try {
      const { existsSync, statSync } = await import('fs');
      const cwd = opts?.cwd;
      if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
        return err(
          `Project directory not found on disk: ${cwd}. The project may have been moved or deleted.`
        );
      }
      if (opts.resumeSessionId && !isValidSessionId(opts.resumeSessionId)) {
        return err(new Error('Invalid session id.'));
      }
      // Background-agent job id (short hex from ~/.claude/jobs/<id>). Validated
      // before it reaches the shell since attach passes it as a CLI arg.
      if (opts.attachJobId && !/^[a-zA-Z0-9_-]{1,64}$/.test(opts.attachJobId)) {
        return err(new Error('Invalid agent id.'));
      }
      if (opts.resumeSessionId && !opts.attachJobId) {
        releaseResume = await reserveTerminalResume(opts.resumeSessionId);
      }

      // Mutual exclusion: a terminal `claude --resume` and the SDK chat must not
      // both write the same <id>.jsonl. If an SDK chat session is live, dispose it
      // before spawning the PTY (both persist to the same transcript file).
      if (currentChatSession) {
        currentChatSession.dispose();
        currentChatSession = null;
        denyAllPending('Session moved to the terminal.');
      }

      const send = (channel: string, ...args: unknown[]) => {
        if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
      };
      // On Windows this routes through cmd.exe to launch the claude.cmd shim (see
      // resolveClaudeCommand). Both ids are validated above, so they are safe to
      // pass through the shell.
      //
      // `attachJobId` means the row is a *live* background agent: `claude --resume`
      // is rejected by the CLI while a session runs as a bg agent, so we `claude
      // attach <id>` into the live worker instead. A stopped/done agent (or a plain
      // session) carries only `resumeSessionId` and reopens with `--resume`.
      const cliArgs = opts.attachJobId
        ? ['attach', opts.attachJobId]
        : opts.resumeSessionId
          ? ['--resume', opts.resumeSessionId]
          : [];
      const { command, args } = resolveClaudeCommand(cliArgs);
      const { id, pid } = createTerminal(
        {
          cwd,
          command,
          args,
          env: claudeEnv(),
          cols: opts.cols,
          rows: opts.rows,
        },
        {
          onData: data => send('terminal:data', id, data),
          onExit: exitCode => {
            releaseResume?.();
            send('terminal:exit', id, exitCode);
          },
        }
      );
      return ok({ id, pid });
    } catch (e) {
      releaseResume?.();
      return err(e);
    }
  }
);

ipcMain.handle('terminal:write', async (_event, id: string, data: string) => {
  writeTerminal(id, data);
  return ok(null);
});

ipcMain.handle('terminal:resize', async (_event, id: string, cols: number, rows: number) => {
  resizeTerminal(id, cols, rows);
  return ok(null);
});

ipcMain.handle('terminal:kill', async (_event, id: string) => {
  killTerminal(id);
  return ok(null);
});

// ─── Remote hosts (#242) ──────────────────────────────────────────────────────
//
// The terminal pane pointed at another machine: the same PTY and the same
// `terminal:data`/`write`/`resize`/`kill`/`exit` channels as above, with the
// system `ssh` as the process instead of a local `claude` (modules/remote-ssh.ts
// says why, and how the command is quoted). Kept apart from `terminal:create` on
// purpose — the local path is not rewired for a layer an upstream "attach to a
// remote session" would retire (anthropics/claude-code#87190). The session runs
// on the host: its registry and transcript are there, so nothing local (Lens,
// Mission Control, the session lists) sees it, and the renderer says so.

// Resolved per call: a dev build points the state directory elsewhere at startup.
const remoteHostsFile = () => join(claudelensDir(), 'remote-hosts.json');

ipcMain.handle('remote:listHosts', async () => {
  try {
    return ok(readRemoteHosts(remoteHostsFile()));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('remote:saveHost', async (_event, input: RemoteHostInput) => {
  try {
    return ok(saveRemoteHost(remoteHostsFile(), input));
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('remote:deleteHost', async (_event, id: string) => {
  try {
    deleteRemoteHost(remoteHostsFile(), id);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle(
  'terminal:createRemote',
  async (
    event,
    opts: {
      hostId: string;
      mode: RemoteLaunchMode;
      dir?: string;
      /** The oldest Claude Code the host may run (`remoteMinClaudeCodeVersion`
       *  in package.json — not `claudeCodeVersion`, which moves every release). */
      minVersion?: string;
      cols?: number;
      rows?: number;
    }
  ) => {
    try {
      const host = findRemoteHost(remoteHostsFile(), opts?.hostId);
      if (!host) return err('That remote host is no longer saved.');
      if (opts.mode !== 'claude' && opts.mode !== 'update') return err('Unknown remote launch.');
      // Throws on a folder or a version the script could not carry safely. The
      // host's system decides the script: POSIX sh, or PowerShell on Windows.
      const remoteCommand = buildRemoteCommand(host.os ?? 'posix', {
        mode: opts.mode,
        dir: opts.dir,
        minVersion: opts.minVersion,
      });
      const send = (channel: string, ...args: unknown[]) => {
        if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
      };
      // A Windows host cannot hand its refusal codes back through ssh when a tty
      // is allocated, so the script also prints them as a marker (remote-ssh.ts).
      const marker = createExitMarkerScanner();
      // A session gets a Lens (#294): a second channel, opened once the connect
      // script says Claude Code is starting, riding this connection's control
      // socket where the client has one.
      const control = opts.mode === 'claude' ? openControlDir() : null;
      const launch = createLaunchMarkerScanner();
      let lens: RemoteLens | null = null;
      // The PTY's local cwd is irrelevant to the remote session; the home folder
      // always exists. The environment is the app's own: ssh forwards none of it
      // beyond TERM (and whatever `SendEnv` the user configured), so the host
      // runs on its own credentials and limits.
      const { id, pid } = createTerminal(
        {
          cwd: os.homedir(),
          command: sshCommand(),
          args: buildSshArgs(host, remoteCommand, control?.path),
          env: process.env,
          cols: opts.cols,
          rows: opts.rows,
        },
        {
          onData: data => {
            marker.feed(data);
            if (lens && !launch.launch()) {
              launch.feed(data);
              const launched = launch.launch();
              if (launched) lens.launched(launched);
            }
            send('terminal:data', id, data);
          },
          onExit: exitCode => {
            lens?.terminalExited();
            remoteLenses.delete(id);
            if (control) closeControlDir(control.dir);
            send('terminal:exit', id, remoteExitCode(exitCode, marker.code()));
          },
        }
      );
      if (opts.mode === 'claude' && opts.dir) {
        lens = new RemoteLens({
          terminalId: id,
          host,
          dir: opts.dir,
          controlPath: control?.path ?? null,
          spawn: spawnLensChannel,
          onChange: state => send('remote:lensState', state),
        });
        remoteLenses.set(id, lens);
      }
      return ok({ id, pid });
    } catch (e) {
      return err(e);
    }
  }
);

// ─── Remote Lens (#294) ───────────────────────────────────────────────────────
//
// Lens and Mission Control for the session a remote pane runs: its registry
// entry and its transcript are on the host, so a second channel reads them
// (modules/remote-lens.ts, remote-watch.ts) and the rows reach the renderer
// from memory — nothing of another machine's work is written here. One reading
// per pane, keyed by the pane's terminal id, gone when the pane is.

const remoteLenses = new Map<string, RemoteLens>();
// The private directories holding each pane's ssh control socket, removed with
// the pane and, failing that, at quit.
const controlDirs = new Set<string>();

function openControlDir(): { dir: string; path: string | undefined } | null {
  if (process.platform === 'win32') return null;
  try {
    // mkdtemp creates the directory 0700: nobody else can reach the socket.
    const dir = mkdtempSync(join(os.tmpdir(), 'cl-'));
    const path = controlPathFor(dir) ?? undefined;
    if (!path) {
      rmSync(dir, { recursive: true, force: true });
      return null;
    }
    controlDirs.add(dir);
    return { dir, path };
  } catch {
    return null;
  }
}

function closeControlDir(dir: string): void {
  controlDirs.delete(dir);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Left in the temp dir; the OS clears it.
  }
}

// The channel runs in a PTY of its own so that ssh, when it cannot ride the
// pane's socket, has somewhere to ask for a password; the Lens shows the
// question and types the answer back.
const spawnLensChannel: LensSpawner = (args, handlers) => {
  const { id } = createTerminal(
    { cwd: os.homedir(), command: sshCommand(), args, env: process.env, cols: 200, rows: 24 },
    { onData: handlers.onData, onExit: handlers.onExit }
  );
  return { write: data => writeTerminal(id, data), kill: () => killTerminal(id) };
};

ipcMain.handle('remote:getLensState', async (_event, terminalId: string) => {
  try {
    return ok(remoteLenses.get(terminalId)?.snapshot() ?? null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('remote:answerLens', async (_event, terminalId: string, text: string) => {
  try {
    if (typeof text !== 'string' || text.length > 4096 || /[\r\n]/.test(text)) {
      return err('That answer cannot be sent.');
    }
    remoteLenses.get(terminalId)?.answer(text);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('remote:retryLens', async (_event, terminalId: string) => {
  try {
    remoteLenses.get(terminalId)?.retry();
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

// The terminal pane's clipboard, read/written through the main process rather
// than `navigator.clipboard`: the packaged renderer is loaded from `file://`,
// where the async Clipboard API's read path depends on a permission the app
// never grants. Electron's own module has no such gate. The Windows/Linux
// copy-paste bindings use both (macOS gets the native Cmd+V paste), and every
// platform writes through here when a program in the pane copies with OSC 52 —
// Claude Code's `c to copy` over ssh (#293) — see TerminalPane.
ipcMain.handle('clipboard:readText', async () => {
  try {
    return ok(clipboard.readText());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('clipboard:writeText', async (_event, text: string) => {
  try {
    clipboard.writeText(text);
    return ok(null);
  } catch (e) {
    return err(e);
  }
});

// ─── Live Monitor IPC ─────────────────────────────────────────────────────────

ipcMain.handle('live:getActiveSessions', async () => {
  try {
    return ok(await readActiveSessions());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('live:getSessions', async () => {
  try {
    return ok(getBgSessions());
  } catch (e) {
    return err(e);
  }
});

// What each live session is doing right now (Monitor). Deliberately NOT joined
// with the registry here: the renderer already receives `ActiveSession[]` on its
// own push channel, and shipping a second copy of it would make two channels
// disagree about the same session for one debounce window.
ipcMain.handle('live:getActivity', async () => {
  try {
    return ok(getSessionActivity());
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('live:startWatch', async (event, hash: string, sessionId?: string) => {
  try {
    const send = (channel: string, payload: unknown) => {
      if (!event.sender.isDestroyed()) event.sender.send(channel, payload);
    };
    const status = await startLiveMonitor({
      projectPath: projectDir(hash),
      sessionId: sessionId ?? null,
      onEvent: liveEvent => send('live:event', liveEvent),
      // A requested session can be published by the registry before its
      // transcript exists, so the monitor may start out waiting for the exact
      // file. When it appears, the renderer has to hear about it: the answer to
      // `startWatch` was `pending` and nothing else would ever correct it.
      onStatus: liveStatus => send('live:watchStatus', liveStatus),
    });
    // `started` is kept for the renderer's older reading of this call; `state`
    // is the honest one — `pending` is neither started nor a failure.
    return ok({ started: status.state === 'tailing', ...status });
  } catch (e) {
    return err(e);
  }
});

ipcMain.handle('live:stopWatch', async () => {
  stopLiveMonitor();
  return ok(null);
});

function openInTerminal(cwd: string, command: string): void {
  const dir = cwd || os.homedir();

  if (process.platform === 'darwin') {
    // Both values are embedded in an AppleScript double-quoted string, so
    // backslashes and quotes must be escaped or a crafted path/command could
    // break out of the string literal.
    const escapeAppleScript = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const escapedCwd = escapeAppleScript(dir);
    const escapedCommand = escapeAppleScript(command);
    const script = [
      'tell application "Terminal"',
      `do script "cd \\"${escapedCwd}\\" && ${escapedCommand}"`,
      'activate',
      'end tell',
    ].join('\n');
    execFile('osascript', ['-e', script]);
    return;
  }

  if (process.platform === 'win32') {
    // `start` is a cmd builtin (hence `cmd /c start`); the empty "" is the
    // window title. `start /d <dir>` sets the working directory for the new
    // window, so we avoid the `cd /d "..." && ...` chain — that broke under
    // cmd's quoting rules (the `&&` plus the quotes around the path stopped
    // cmd /k from stripping the outer quotes, yielding "The filename,
    // directory name, or volume label syntax is incorrect").
    // `cmd /k` runs the command and keeps the window open. The command tokens
    // are passed individually so Node doesn't wrap them in a single quoted arg.
    execFile('cmd.exe', ['/c', 'start', '', '/d', dir, 'cmd', '/k', ...command.split(' ')]);
    return;
  }

  // Linux: no single standard terminal, so try common emulators in order and
  // fall through on ENOENT. We pass the working directory via the spawn `cwd`
  // option (and `--working-directory` where supported) to avoid quoting it into
  // the shell command. `exec $SHELL` keeps the window open after the command.
  const shell = process.env.SHELL || 'bash';
  const inner = `${command}; exec ${shell}`;
  const candidates: Array<[string, string[]]> = [
    ['x-terminal-emulator', ['-e', 'bash', '-lc', inner]],
    ['gnome-terminal', ['--working-directory', dir, '--', 'bash', '-lc', inner]],
    ['konsole', ['--workdir', dir, '-e', 'bash', '-lc', inner]],
    ['xfce4-terminal', [`--working-directory=${dir}`, '-x', 'bash', '-lc', inner]],
    ['xterm', ['-e', 'bash', '-lc', inner]],
  ];

  const tryNext = (i: number): void => {
    if (i >= candidates.length) return;
    const [bin, args] = candidates[i];
    const child = execFile(bin, args, { cwd: dir });
    child.on('error', (e: NodeJS.ErrnoException) => {
      // Emulator not installed — try the next one.
      if (e?.code === 'ENOENT') tryNext(i + 1);
    });
  };
  tryNext(0);
}

async function startWatcher() {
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
  if (mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents) {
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
  if (currentAiProcess) {
    currentAiProcess.kill();
    currentAiProcess = null;
  }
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
  for (const dir of [...controlDirs]) closeControlDir(dir);
});
