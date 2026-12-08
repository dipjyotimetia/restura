/**
 * Side rows for records a store rejects on hydration (`<persistName>__invalid-…`).
 * They live in the store's own table, with the same protection as the live row
 * (encrypted where the live row is), not in the plaintext `metadata` quarantine.
 *
 * - Written straight to Dexie, NOT through the store's persist adapter: an
 *   adapter write broadcasts to peer tabs, and a peer has no rehydrator for a
 *   side row, so it would latch the name stale and show a false "changed in
 *   another window" notice (writeCoordination also ignores such names).
 * - Content-addressed: the rejects stay in the live row until its next write,
 *   so every hydration (launch, peer rehydrate) sees the same ones again. The
 *   key is a hash of the rejected state, so identical rejects are written once.
 * - Capped: only the newest `keep` side rows per prefix are kept.
 * - Recoverable: the app never reads them back. They travel in every backup
 *   export (Settings → Backup), and {@link listRejectedSideRows} lets startup
 *   diagnostics say they exist.
 */

import { db } from '../database';
import { setDexieStorageItemStrict } from '../dexie-storage';
import { isSideRowName } from './sideRowNames';

type SideRowTable = Parameters<typeof setDexieStorageItemStrict>[0];

/** Side rows kept per store; older ones are deleted when a new one is written. */
export const MAX_SIDE_ROWS_PER_STORE = 10;

/** Keys known to be on disk this session, so a re-hydration skips even the lookup. */
const written = new Set<string>();

/** FNV-1a 64-bit, as 16 hex chars: a dedupe key, not a security boundary. */
function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Content key for a side row. SHA-256 where Web Crypto exists; `crypto.subtle`
 * is undefined outside a secure context (a self-host served over plain HTTP on
 * a non-localhost name), and there the rejects must still be saved, so FNV-1a
 * stands in. The key only deduplicates rows, so the weaker hash is fine.
 */
export async function contentHash(json: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return fnv1a64(json);
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(json));
  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Save `value` (a persist-shaped `{ state, version }`) under `${prefix}<hash>`
 * unless that exact row already exists, then delete all but the newest `keep`
 * rows with `prefix`. Best-effort: failures are logged, never thrown. Resolves
 * to the row key, or null when nothing could be saved.
 */
export async function saveRejectedSideRow(
  table: SideRowTable,
  prefix: string,
  value: { state: unknown; version: number },
  keep: number = MAX_SIDE_ROWS_PER_STORE
): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    const key = `${prefix}${await contentHash(JSON.stringify(value.state))}`;
    const cacheKey = `${table}/${key}`;
    if (written.has(cacheKey)) return key;
    const dexieTable = db.table(table);
    if (!(await dexieTable.get(key))) {
      await setDexieStorageItemStrict(table, key, value);
    }
    written.add(cacheKey);
    const rows = (await dexieTable.where('id').startsWith(prefix).toArray()) as Array<{
      id: string;
      updatedAt?: number;
    }>;
    if (rows.length > keep) {
      const stale = rows
        // Newest first; the row just saved always survives a same-millisecond tie.
        .sort((a, b) =>
          a.id === key ? -1 : b.id === key ? 1 : (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
        )
        .slice(keep)
        .map((row) => row.id);
      await dexieTable.bulkDelete(stale);
      for (const id of stale) written.delete(`${table}/${id}`);
    }
    return key;
  } catch (error) {
    console.error(`[persistence] could not save rejected records under "${prefix}":`, error);
    return null;
  }
}

/**
 * Tables whose stores write side rows (useEnvironmentStore, useWorkflowStore).
 * A new `saveRejectedSideRow` caller must add its table here, or startup
 * diagnostics will not report its rows.
 */
export const SIDE_ROW_TABLES = [
  'environments',
  'workflows',
] as const satisfies readonly SideRowTable[];

/** Side rows on disk, per table. Best-effort: an unreadable table lists nothing. */
export async function listRejectedSideRows(): Promise<Array<{ table: SideRowTable; key: string }>> {
  const found: Array<{ table: SideRowTable; key: string }> = [];
  for (const table of SIDE_ROW_TABLES) {
    try {
      const keys = (await db.table(table).toCollection().primaryKeys()) as unknown[];
      for (const key of keys) {
        if (typeof key === 'string' && isSideRowName(key)) found.push({ table, key });
      }
    } catch {
      /* best-effort diagnostics */
    }
  }
  return found;
}

/** Test-only: forget which side rows this session has written. */
export function resetSideRowsForTests(): void {
  written.clear();
}
