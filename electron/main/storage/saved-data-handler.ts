/** IPC for {@link SavedDataGuard} and for encrypted store files that had to be reset. */

import { app, BrowserWindow, ipcMain } from 'electron';
import { z } from 'zod';
import { EVENT, IPC } from '../../shared/channels';
import { createValidatedHandler, NoInputSchema } from '../ipc/ipc-validators';
import { hasRecordedConsentSync, readConsentSync } from '../lifecycle/telemetry-consent';
import { listResetStoreFiles, onStoreFileReset } from './resilient-store';
import { SavedDataGuard } from './saved-data-guard';

const ReportSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('open'), rows: z.number().int().nonnegative() }).strict(),
  z.object({ status: z.literal('unopenable') }).strict(),
]);
const RestartSchema = z.enum(['restore', 'start-empty']);

let guard: SavedDataGuard | null = null;

function getGuard(): SavedDataGuard {
  guard ??= new SavedDataGuard(app.getPath('userData'));
  return guard;
}

/** Copy the database aside; call before the first window opens. */
export function protectSavedData(): void {
  getGuard().beforeFirstWindow();
}

/** An AppImage or a portable build runs from a temporary folder: start the file the user has. */
function relaunch(): void {
  const execPath = process.env.APPIMAGE ?? process.env.PORTABLE_EXECUTABLE_FILE;
  app.relaunch({
    // A link this run was started with was already handled.
    args: process.argv.slice(1).filter((arg) => !arg.startsWith('restura://')),
    ...(execPath ? { execPath } : {}),
  });
  app.quit();
}

/** Returns the disposer. */
export function registerSavedDataIPC(): () => void {
  ipcMain.handle(
    IPC.savedData.report,
    createValidatedHandler(IPC.savedData.report, ReportSchema, async (report) => ({
      problem: getGuard().report(report),
      optedOutOfErrorReports: hasRecordedConsentSync() && !readConsentSync(),
    }))
  );
  ipcMain.handle(
    IPC.savedData.dismiss,
    createValidatedHandler(IPC.savedData.dismiss, NoInputSchema, async () => getGuard().dismiss())
  );
  ipcMain.handle(
    IPC.savedData.restart,
    createValidatedHandler(IPC.savedData.restart, RestartSchema, async (choice) => {
      getGuard().chooseForNextStart(choice);
      relaunch();
    })
  );
  ipcMain.handle(
    IPC.savedData.deleteCopies,
    createValidatedHandler(IPC.savedData.deleteCopies, NoInputSchema, async () =>
      getGuard().deleteCopies()
    )
  );
  ipcMain.handle(
    IPC.savedData.resetFiles,
    createValidatedHandler(IPC.savedData.resetFiles, NoInputSchema, async () => ({
      folder: app.getPath('userData'),
      files: [...listResetStoreFiles()],
    }))
  );
  return onStoreFileReset(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(EVENT.savedDataFileReset);
    }
  });
}
