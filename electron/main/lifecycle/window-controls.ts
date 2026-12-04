import type { BrowserWindow } from 'electron';
import { BrowserWindow as BrowserWindowCtor, ipcMain } from 'electron';
import { IPC } from '../../shared/channels';
import { createValidatedListener, NoInputSchema } from '../ipc/ipc-validators';

/**
 * Window controls act on the window that sent the request, never on whichever
 * window happens to be focused: with several windows open the focused one is
 * routinely not the one whose title-bar button was clicked.
 */
function senderWindow(
  event: Electron.IpcMainEvent,
  getMainWindow: () => BrowserWindow | null
): BrowserWindow | null {
  const win = BrowserWindowCtor.fromWebContents(event.sender) ?? getMainWindow();
  return win && !win.isDestroyed() ? win : null;
}

export function registerWindowControlsIPC(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.on(
    IPC.window.minimize,
    createValidatedListener(IPC.window.minimize, NoInputSchema, (event) => {
      senderWindow(event, getMainWindow)?.minimize();
    })
  );

  ipcMain.on(
    IPC.window.maximize,
    createValidatedListener(IPC.window.maximize, NoInputSchema, (event) => {
      const win = senderWindow(event, getMainWindow);
      if (!win) return;
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    })
  );

  ipcMain.on(
    IPC.window.close,
    createValidatedListener(IPC.window.close, NoInputSchema, (event) => {
      senderWindow(event, getMainWindow)?.close();
    })
  );
}
