/**
 * Small builders for `MigrationStep`s. Steps receive unvalidated persisted data,
 * so they must be total: a step that throws quarantines the whole row and the
 * store hydrates empty. Malformed input is passed through for the store's
 * `merge` (or schema) to deal with record by record.
 */

import type { MigrationStep } from './types';

export function isPersistedRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A version bump that needs no data change: the bump exists so zustand rewrites
 * the row (a fix-up in `merge` then reaches disk), or a field was added that
 * `merge` / the defaults backfill. `name` says why, for telemetry and the graph.
 */
export function passthroughStep(fromVersion: number, name: string): MigrationStep {
  return { name, fromVersion, apply: (state) => ({ state }) };
}

/**
 * Map `state[field]` element by element when `state` is a record and the field
 * is an array; anything else is returned unchanged.
 */
export function mapPersistedArray(
  state: unknown,
  field: string,
  map: (item: unknown) => unknown
): unknown {
  if (!isPersistedRecord(state)) return state;
  const list = state[field];
  if (!Array.isArray(list)) return state;
  return { ...state, [field]: list.map(map) };
}
