import { app, type BrowserWindow, ClipboardItem, clipboard, ipcMain, nativeImage } from 'electron';
import { IPC } from '../../shared/channels';
import {
  BugReportScreenshotSchema,
  createValidatedEventHandler,
  createValidatedHandler,
  NoInputSchema,
} from '../ipc/ipc-validators';
import { getRequestLogHistory } from '../lifecycle/request-logger';

/**
 * The window whose renderer asked: the bug report describes that window, which
 * need not be the focused one (another window may have taken focus since).
 * Falls back to the active window only when the sender has no live window.
 */
function requestingContents(
  event: Electron.IpcMainInvokeEvent,
  getMainWindow: () => BrowserWindow | null
): Electron.WebContents | null {
  if (!event.sender.isDestroyed()) return event.sender;
  const window = getMainWindow();
  return window && !window.isDestroyed() ? window.webContents : null;
}

export function registerBugReportIPC(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle(
    IPC.bugReport.captureScreenshot,
    createValidatedEventHandler(
      IPC.bugReport.captureScreenshot,
      NoInputSchema,
      async (_input, event) => {
        const contents = requestingContents(event, getMainWindow);
        if (!contents) return { ok: false as const, error: 'No Restura window is available.' };
        try {
          const image = await contents.capturePage();
          const imageDataUrl = image.toDataURL();
          if (!imageDataUrl.startsWith('data:image/png;base64,')) {
            return { ok: false as const, error: 'The window screenshot was not a PNG.' };
          }
          return { ok: true as const, imageDataUrl };
        } catch (error) {
          return {
            ok: false as const,
            error: error instanceof Error ? error.message : 'Screenshot capture failed.',
          };
        }
      }
    )
  );

  ipcMain.handle(
    IPC.bugReport.getDiagnostics,
    createValidatedEventHandler(
      IPC.bugReport.getDiagnostics,
      NoInputSchema,
      async (_input, event) => {
        const contents = requestingContents(event, getMainWindow);
        const requestLogs = await getRequestLogHistory(25);
        return {
          appVersion: app.getVersion(),
          platform: 'electron' as const,
          operatingSystem:
            process.platform === 'darwin'
              ? 'macOS'
              : process.platform === 'win32'
                ? 'Windows'
                : 'Linux',
          browser: `Electron ${process.versions.electron} (Chromium ${process.versions.chrome})`,
          route: contents?.getURL() ?? '[unknown]',
          capturedAt: new Date().toISOString(),
          runtimeErrors: [],
          requestLogs: requestLogs.map((entry) => ({
            timestamp: new Date(entry.ts).toISOString(),
            protocol: entry.protocol,
            method: entry.method,
            url: entry.url,
            status: entry.status,
            durationMs: entry.durationMs,
            ...(entry.error ? { error: entry.error } : {}),
          })),
        };
      }
    )
  );

  ipcMain.handle(
    IPC.bugReport.copyScreenshot,
    createValidatedHandler(
      IPC.bugReport.copyScreenshot,
      BugReportScreenshotSchema,
      async (imageDataUrl) => {
        const image = nativeImage.createFromDataURL(imageDataUrl);
        if (image.isEmpty())
          return { ok: false as const, error: 'The screenshot could not be decoded.' };
        const png = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' });
        await clipboard.write([new ClipboardItem({ 'image/png': png })]);
        return { ok: true as const };
      }
    )
  );
}
