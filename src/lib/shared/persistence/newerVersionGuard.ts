/**
 * Rows written by a NEWER build are loaded read-only (ADR 0014). zustand calls
 * `migrate` for any version mismatch, including a newer row, and then re-saves
 * the result under this build's older version; the newer build would later
 * re-run its migrations on already-migrated data. Every persisted store's
 * `migrate` calls this first: for a newer row it latches the row's writes off
 * (writeCoordination `blockRowWrites`) and the caller returns the persisted
 * state unchanged.
 */

import { blockRowWrites } from './writeCoordination';

/**
 * Returns true when `persistedVersion` is newer than `currentVersion`; the row
 * `table/name` is then never written in this session. The caller must return
 * the persisted state untouched.
 */
export function holdNewerRow(
  table: string,
  name: string,
  persistedVersion: number,
  currentVersion: number
): boolean {
  if (!(persistedVersion > currentVersion)) return false;
  blockRowWrites(
    `${table}/${name}`,
    `it was saved by a newer version of the app (v${persistedVersion}, this build ` +
      `understands v${currentVersion}); it is loaded read-only and changes are not saved.`
  );
  return true;
}

/** Wrap a hand-written `migrate` with {@link holdNewerRow}. */
export function guardNewerRows<S>(
  table: string,
  name: string,
  currentVersion: number,
  migrate: (persistedState: unknown, version: number) => S | Promise<S>
): (persistedState: unknown, version: number) => S | Promise<S> {
  return (persistedState, version) =>
    holdNewerRow(table, name, version, currentVersion)
      ? (persistedState as S)
      : migrate(persistedState, version);
}
