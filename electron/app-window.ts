// The main window and what speaks for it when it is not in front: the Dock
// badge, the taskbar progress, the menu bar icon and the notifications.

import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  Notification,
  session,
  shell,
  Tray,
} from 'electron';
import { join } from 'path';
import { randomUUID } from 'crypto';

import { readPrefs } from './modules/prefs-store';
import { readActiveSessions } from './modules/sessions-registry-reader';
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
  sublabelsShown,
  trayModel,
  trayTitle,
  waitingIds,
  type TrayModel,
} from './modules/status-surface';
import type { StatusSummary } from './shared/status-surface';

let mainWindow: BrowserWindow | null = null;

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

// Push to the renderer only when the window and its webContents are still alive.
// A bare `mainWindow?.webContents.send(...)` guards a null window but not a
// destroyed one: a file-watcher event firing while the window is closing or
// reloading throws "Object has been destroyed" from the main process.
export function safeSend(channel: string, ...args: unknown[]): void {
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

export function clearBadge(): void {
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

export function applyStatus(next: StatusSummary | null): void {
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
export function resetStatus(): void {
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

export function destroyTray(): void {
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
export function notifyFromRegistry(sessions: Awaited<ReturnType<typeof readActiveSessions>>): void {
  const events = diffRegistry(sessions, registryDiffState, { now: Date.now, mkId: randomUUID });
  for (const e of events) emitNotification(e);
}

// Build a chat-source notification. cwd is supplied by the caller (the live
// session's working dir) so the renderer can offer "Open session". Suppressed
// when the window is focused: the in-app chat already shows the permission dialog
// / inline error, so a toast there would just duplicate it. Notifications earn
// their keep when the user has tabbed away.
export function emitChatNotification(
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
export function setupContentSecurityPolicy() {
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

export function createWindow() {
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
