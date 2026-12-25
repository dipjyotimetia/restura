/**
 * Compares what the stores loaded at start with what was there before, so an
 * empty app over lost or unreadable data is never silent. Only the desktop main
 * process remembers what was there (electron/main/storage/saved-data-guard.ts);
 * on the web this reports a database that could not be read.
 */

import type { SavedDataProblem, SavedDataReport } from '../../../../electron/types/electron-api';
import { db } from '../database';
import { getElectronAPI } from '../platform';
import { whenHydrationReadsSettled } from './hydrationGate';
import { hasReadFailure, takeDatabaseCreated } from './storageEvents';

export interface SavedDataCheck {
  problem: SavedDataProblem | null;
  /** Error reports were switched off before; the settings that say so may be gone. */
  optedOutOfErrorReports: boolean;
}

let watchingFirstRow = false;

/** From the first saved row on, an empty database at start means the data is gone. */
function reportFirstRow(report: (report: SavedDataReport) => Promise<unknown>): void {
  if (watchingFirstRow) return;
  watchingFirstRow = true;
  const onCreating = () => {
    for (const table of userTables()) table.hook('creating').unsubscribe(onCreating);
    void report({ status: 'open', rows: 1 }).catch(() => undefined);
  };
  for (const table of userTables()) table.hook('creating', onCreating);
}

const userTables = () => db.tables.filter(({ name }) => name !== 'metadata');

async function countRows(): Promise<number> {
  const counts = await Promise.all(userTables().map((table) => table.count()));
  return counts.reduce((sum, count) => sum + count, 0);
}

export async function checkSavedData(): Promise<SavedDataCheck> {
  await whenHydrationReadsSettled();
  let report: SavedDataReport = { status: 'unopenable' };
  if (!hasReadFailure()) {
    try {
      const rows = await countRows();
      // Rows in a database made just now are defaults, not the user's data.
      report = { status: 'open', rows: takeDatabaseCreated() ? 0 : rows };
    } catch {
      // Cannot be read: reported as such.
    }
  }
  const api = getElectronAPI()?.savedData;
  if (!api) {
    const problem: SavedDataProblem = { kind: 'unopenable', folder: '' };
    return {
      problem: report.status === 'unopenable' ? problem : null,
      optedOutOfErrorReports: false,
    };
  }
  if (report.status === 'open' && report.rows === 0) reportFirstRow(api.report);
  return api.report(report);
}
