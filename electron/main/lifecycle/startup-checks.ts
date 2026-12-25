/** Checks and process hooks main.ts needs before the first window exists. */

import { mkdtempSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { app, dialog } from 'electron';

/** Why the profile folder cannot be written to, or null when it can. */
export function profileWriteProblem(dir: string = app.getPath('userData')): string | null {
  try {
    // A real write: access() says yes on a full disk, and for root.
    rmdirSync(mkdtempSync(join(dir, '.write-check-')));
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * The single-instance lock was refused. That means another Restura is running,
 * unless the lock file itself could not be made: say so instead of vanishing.
 */
export async function quitWithoutInstanceLock(): Promise<void> {
  const dir = app.getPath('userData');
  const problem = profileWriteProblem(dir);
  if (problem === null) {
    app.quit();
    return;
  }
  await app.whenReady();
  dialog.showErrorBox(
    'Restura cannot start',
    `Restura cannot write to its data folder:\n${dir}\n\n${problem}\n\n` +
      'Check that the disk is not full or read-only and that the folder belongs to your user account, then start Restura again.'
  );
  app.exit(1);
}

/**
 * Log-out, shutdown, `kill` and Ctrl+C quit the app the normal way, so the last
 * edits are saved and unsaved folder collections are asked about. Call once the
 * app is ready: Electron sets its own handlers for these signals before that.
 */
export function quitOnSignals(): void {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => app.quit());
  }
}
