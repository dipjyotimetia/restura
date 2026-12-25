import * as fs from 'node:fs';
import * as path from 'node:path';
import { createLogger } from '@shared/runtime/logger';
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from 'electron';
import { z } from 'zod';
import { IPC } from '../shared/channels';
import type { KeyedRateLimiter } from './ipc/ipc-rate-limiter';
import { createValidatedHandler, NoInputSchema, SAFE_OPEN_PROTOCOLS } from './ipc/ipc-validators';
import { bindLimiterToWebContents } from './ipc/rate-limiter-cleanup';
import { attachEditContextMenu } from './lifecycle/edit-context-menu';
import { createApplicationMenu } from './lifecycle/menu';
import { watchSmokeWindow } from './lifecycle/process-guard';
import { attachQuitGuard } from './lifecycle/quit-guard';
import { createReloadTracker, rendererGoneAction } from './lifecycle/renderer-recovery';

/**
 * Compiled main lives at dist/electron/electron/main/main.js; the Electron
 * renderer build (Cloudflare plugin skipped) emits the SPA to dist/web/.
 * electron-builder mirrors the project-relative tree into the asar, so the
 * renderer is three levels up from __dirname. (No `client/` subdir — that
 * only exists for the Cloudflare web build.)
 */
export const RENDERER_DIR = path.join(__dirname, '../../../web');

const log = createLogger('window-manager');

export interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized: boolean;
}

// Remembered separately from BrowserWindow.getFocusedWindow() because the
// latter returns null when the app is backgrounded — exactly the case
// auto-updater dialogs and tray clicks hit. lastFocusedWindow is set on
// each window's 'focus' event and survives a backgrounded app.
let lastFocusedWindow: BrowserWindow | null = null;

/**
 * Returns the renderer window UI surfaces should target: the focused window,
 * else the last-focused, else any live window. Replaces the legacy
 * single-window `getMainWindow` ref so multi-window scenarios (window:new
 * IPC, macOS dock activate) don't leave callers holding a destroyed handle.
 */
export function getActiveWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) return focused;
  if (lastFocusedWindow && !lastFocusedWindow.isDestroyed()) return lastFocusedWindow;
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null;
}

/**
 * The active window, or a new one when none exists (macOS keeps the app alive
 * after the last window closes). Only valid after `app` is ready.
 */
export function getOrCreateWindow(isDev: boolean): BrowserWindow {
  return getActiveWindow() ?? createMainWindow(isDev);
}

let startupWindowCreated = false;

/** The window whenReady opens. Everything else waits for it, see below. */
export function createStartupWindow(isDev: boolean): BrowserWindow {
  startupWindowCreated = true;
  return createMainWindow(isDev);
}

/**
 * {@link getOrCreateWindow} for events that can fire while the app is still
 * starting (a second launch, a link). Until the startup window exists it opens
 * none: that window is on its way, and two would share one set of tabs.
 */
export function openWindowAfterStartup(isDev: boolean): BrowserWindow | null {
  return startupWindowCreated ? getOrCreateWindow(isDev) : null;
}

/** Run `fn` once the window's renderer has finished loading (immediately if it has). */
export function runWhenWindowLoaded(win: BrowserWindow, fn: (w: BrowserWindow) => void): void {
  if (win.isDestroyed()) return;
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', () => {
      if (!win.isDestroyed()) fn(win);
    });
    return;
  }
  fn(win);
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_VISIBLE_PX = 100;
/** The strip at the window's top edge the user drags it by, and how much of it must show. */
const TITLE_BAR_PX = 30;
const MIN_VISIBLE_TITLE_BAR_PX = 20;

/** True when some work area shows enough of the window's title bar to drag it by. */
export function titleBarReachable(bounds: Rect, workAreas: Rect[]): boolean {
  const titleBottom = bounds.y + Math.min(TITLE_BAR_PX, bounds.height);
  return workAreas.some((area) => {
    const w = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
    const h = Math.min(titleBottom, area.y + area.height) - Math.max(bounds.y, area.y);
    return w >= MIN_VISIBLE_PX && h >= MIN_VISIBLE_TITLE_BAR_PX;
  });
}

/**
 * Drop a saved position whose title bar no connected display shows (e.g. a
 * monitor was unplugged) so the OS places the window on a visible screen instead.
 */
export function sanitizeWindowState(state: WindowState, workAreas: Rect[]): WindowState {
  if (state.x === undefined || state.y === undefined) return state;
  if (workAreas.length === 0) return state;
  const bounds = { x: state.x, y: state.y, width: state.width, height: state.height };
  if (titleBarReachable(bounds, workAreas)) return state;
  const { x: _x, y: _y, ...rest } = state;
  return rest;
}

/**
 * Zod schema mirroring WindowState. Validated on load so that a corrupted
 * window-state.json (partial flush after crash, hand-edit, version skew)
 * cannot poison BrowserWindow construction with the wrong types — we just
 * fall back to defaults.
 */
const WindowStateSchema = z.object({
  width: z.number(),
  height: z.number(),
  x: z.number().optional(),
  y: z.number().optional(),
  isMaximized: z.boolean(),
});

const defaultWindowState: WindowState = {
  width: 1400,
  height: 900,
  isMaximized: false,
};

export function getWindowStatePath(): string {
  return path.join(app.getPath('userData'), 'window-state.json');
}

export function loadWindowState(): WindowState {
  try {
    const statePath = getWindowStatePath();
    if (fs.existsSync(statePath)) {
      const data = fs.readFileSync(statePath, 'utf-8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch (err) {
        log.error('window-state JSON parse failed', {
          error: err instanceof Error ? err.message : String(err),
        });
        return defaultWindowState;
      }
      const result = WindowStateSchema.safeParse(parsed);
      if (!result.success) {
        log.error('window-state schema validation failed', { issues: result.error.issues });
        return defaultWindowState;
      }
      return sanitizeWindowState(
        { ...defaultWindowState, ...result.data },
        app.isReady() ? screen.getAllDisplays().map((d) => d.workArea) : []
      );
    }
  } catch {
    log.error('failed to load window state');
  }
  return defaultWindowState;
}

export function saveWindowState(win: BrowserWindow): void {
  try {
    // Normal (restored) bounds, so a maximised window does not persist the
    // screen-filling size as its restore size.
    const bounds = win.getNormalBounds();
    const state: WindowState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized: win.isMaximized(),
    };
    fs.writeFileSync(getWindowStatePath(), JSON.stringify(state, null, 2));
  } catch {
    log.error('failed to save window state');
  }
}

// NOTE: this module MUST stay at electron/main/ root. The `__dirname`-relative
// paths here (resources, preload.js, web/index.html) are calibrated to the
// compiled location dist/electron/electron/main/; moving this file into a
// subdirectory adds a path segment and breaks them at runtime — and neither tsc
// nor the unit tests catch it (only a packaged/e2e run would).
export function getResourcePath(resource: string, isDev: boolean): string {
  if (isDev) {
    return path.join(__dirname, '../../../electron/resources', resource);
  } else {
    return path.join(app.getAppPath(), 'electron/resources', resource);
  }
}

export function getIconPath(isDev: boolean): string | undefined {
  const pngPath = getResourcePath('icon.png', isDev);
  if (fs.existsSync(pngPath)) {
    return pngPath;
  }
  if (process.platform === 'darwin') {
    const icnsPath = getResourcePath('icon.icns', isDev);
    if (fs.existsSync(icnsPath)) return icnsPath;
  } else if (process.platform === 'win32') {
    const icoPath = getResourcePath('icon.ico', isDev);
    if (fs.existsSync(icoPath)) return icoPath;
  }
  return undefined;
}

const CASCADE_OFFSET = 30;

/**
 * Position for a new window. The first window uses the saved position; any
 * further window is offset from a live one so it doesn't open exactly on top.
 */
export function cascadePosition(
  saved: { x?: number; y?: number },
  reference: { x: number; y: number } | null
): { x?: number; y?: number } {
  if (!reference) return { x: saved.x, y: saved.y };
  return { x: reference.x + CASCADE_OFFSET, y: reference.y + CASCADE_OFFSET };
}

/**
 * window-state.json is a single file shared by every window; only the last
 * window to close writes it so a secondary window can't clobber the primary's.
 */
export function shouldPersistWindowState(otherLiveWindows: number): boolean {
  return otherLiveWindows === 0;
}

/** A handler that fails to load must not stop the window from opening. */
function optionalLimiters(feature: string, load: () => KeyedRateLimiter[]): KeyedRateLimiter[] {
  try {
    return load();
  } catch (err) {
    log.error('startup feature failed', {
      feature,
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    return [];
  }
}

function windowLimiters(): KeyedRateLimiter[] {
  return [
    ...optionalLimiters('http', () => [
      require('./handlers/http-handler').httpRateLimiter,
      require('./handlers/http-handler').httpBulkRateLimiter,
    ]),
    ...optionalLimiters('grpc', () => [
      require('./handlers/grpc-handler').grpcRateLimiter,
      require('./handlers/grpc-handler').grpcStreamRateLimiter,
    ]),
    ...optionalLimiters('websocket', () => [
      require('./handlers/websocket-handler').wsRateLimiter,
      require('./handlers/websocket-handler').wsPingRateLimiter,
    ]),
    ...optionalLimiters('socketio', () => [
      require('./handlers/socketio-handler').socketIoRateLimiter,
    ]),
    ...optionalLimiters('sse', () => [require('./handlers/sse-handler').sseRateLimiter]),
    ...optionalLimiters('mcp', () => [
      require('./handlers/mcp-handler').mcpRateLimiter,
      require('./handlers/mcp-handler').mcpRequestRateLimiter,
      require('./handlers/mcp-handler').mcpCancelRateLimiter,
    ]),
    ...optionalLimiters('kafka', () => [require('./handlers/kafka-handler').kafkaRateLimiter]),
    ...optionalLimiters('mqtt', () => [require('./handlers/mqtt-handler').mqttRateLimiter]),
    ...optionalLimiters('git', () => [require('./handlers/git-handler').gitRateLimiter]),
    ...optionalLimiters('notifications', () => [
      require('./notifications').notificationRateLimiter,
    ]),
    ...optionalLimiters('secret-handles', () => [
      require('./security/secret-handle-store').secretRateLimiter,
    ]),
  ];
}

function attachRendererRecovery(win: BrowserWindow): void {
  const tracker = createReloadTracker();
  win.webContents.on('did-finish-load', () => tracker.markLoaded());
  win.on('closed', () => tracker.reset());
  // Renderer warnings/errors (incl. uncaught errors and unhandled rejections)
  // land in the main log; info/debug stay out to avoid noise and leaking data.
  // Redaction happens in the electron-log hook.
  let consoleWindowStart = 0;
  let consoleCount = 0;
  win.webContents.on('console-message', (details) => {
    if (details.level !== 'warning' && details.level !== 'error') return;
    // Rate limit (renderer error loops must not flood/rotate the log).
    const now = Date.now();
    if (now - consoleWindowStart > 10_000) {
      consoleWindowStart = now;
      consoleCount = 0;
    }
    if (++consoleCount > 20) return;
    const rendererLog = details.level === 'error' ? log.error : log.warn;
    rendererLog('renderer console', {
      message: details.message.slice(0, 1000),
      // Basename only: full paths/URLs add noise and can carry identifiers.
      source: details.sourceId.split(/[\\/]/).pop()?.split('?')[0] ?? '',
      line: details.lineNumber,
    });
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    tracker.markCrashed();
    const previous = tracker.count();
    const action = rendererGoneAction(previous, details.reason);
    log.error('renderer gone', { reason: details.reason, exitCode: details.exitCode, action });
    if (action === 'ignore' || win.isDestroyed()) return;
    if (action === 'reload') {
      tracker.recordReload();
      win.webContents.reload();
      return;
    }
    void dialog
      .showMessageBox(win, {
        type: 'error',
        title: 'Restura window crashed',
        message: 'This window crashed and could not recover automatically.',
        detail: 'Details were saved to the Restura log. You can reload the window or close it.',
        buttons: ['Reload', 'Close'],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response !== 0 || win.isDestroyed()) return;
        tracker.reset();
        win.webContents.reload();
      });
  });

  win.on('unresponsive', () => {
    log.error('renderer unresponsive');
    void dialog
      .showMessageBox(win, {
        type: 'warning',
        title: 'Restura is not responding',
        message: 'The window is not responding.',
        detail:
          'You can keep waiting, or reload the window. Details were saved to the Restura log.',
        buttons: ['Wait', 'Reload'],
        defaultId: 0,
        cancelId: 0,
      })
      .then(({ response }) => {
        if (response === 1 && !win.isDestroyed()) win.webContents.reload();
      });
  });
}

export function createMainWindow(isDev: boolean): BrowserWindow {
  const windowState = loadWindowState();
  const referenceWindow = getActiveWindow();
  const position = cascadePosition(
    windowState,
    referenceWindow ? referenceWindow.getBounds() : null
  );

  const mainWindow = new BrowserWindow({
    width: windowState.width,
    height: windowState.height,
    x: position.x,
    y: position.y,
    minWidth: 800,
    minHeight: 600,
    title: 'Restura',
    ...(getIconPath(isDev) && { icon: getIconPath(isDev) }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
    show: false,
    backgroundColor: '#0a0a0a',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 15, y: 13 },
  });

  if (windowState.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.on('focus', () => {
    lastFocusedWindow = mainWindow;
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('close', () => {
    const others = BrowserWindow.getAllWindows().filter(
      (w) => w !== mainWindow && !w.isDestroyed()
    ).length;
    if (shouldPersistWindowState(others)) saveWindowState(mainWindow);
  });
  // Flush the renderer (and, for the last window, ask about unsaved folder
  // collections) before the window goes away. No-op until main installs it.
  attachQuitGuard(mainWindow);

  // Nothing here uses WebRTC, and no CSP governs it: keep a visualizer
  // template from sending UDP with it (TURN over TCP stays possible).
  mainWindow.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

  // Attach before loadFile/loadURL so a fast load cannot finish first.
  watchSmokeWindow(mainWindow);

  // Load the app
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(RENDERER_DIR, 'index.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const { protocol } = new URL(url);
      if ((SAFE_OPEN_PROTOCOLS as readonly string[]).includes(protocol)) {
        shell.openExternal(url);
      }
    } catch {
      /* ignore malformed URLs */
    }
    return { action: 'deny' };
  });

  const menu = createApplicationMenu(mainWindow, () => getOrCreateWindow(isDev));
  Menu.setApplicationMenu(menu);
  attachEditContextMenu(mainWindow);

  // Drop per-webContents rate-limit buckets when the renderer is destroyed.
  // Keeps the keyed-limiter Maps from accumulating dead webContents ids
  // across the app lifetime (windows opened/closed, reloads, etc.).
  bindLimiterToWebContents(windowLimiters(), mainWindow.webContents);
  attachRendererRecovery(mainWindow);

  return mainWindow;
}

export function registerNewWindowIPC(isDev: boolean): void {
  ipcMain.handle(
    IPC.window.new,
    createValidatedHandler(IPC.window.new, NoInputSchema, async () => {
      createMainWindow(isDev);
    })
  );
}
