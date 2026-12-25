/**
 * One row per entry for a store whose state is a long list (history).
 *
 * As a single row, every new entry made the app serialise, encrypt and write
 * the whole list again: over 100 MB per send with a long history. Here the
 * store's row holds only the small part of the state and `rows`, the ids of the
 * entry rows in order; a write stores the entries it has not stored before and
 * deletes the ones that left the list.
 *
 * Entries are compared by reference: the store must replace a changed entry,
 * never edit it in place.
 */

import type { Table } from 'dexie';
import { v4 as uuidv4 } from 'uuid';
import type { StorageValue } from 'zustand/middleware';
import {
  createStorageRecord,
  isQuarantineRow,
  QUARANTINE_SUFFIX,
  quarantineRow,
  UNPARSEABLE_SUFFIX,
} from './storageRecord';

/** Entries sealed or opened per turn, so a long list does not block the window. */
const CHUNK = 25;

type Row = { id: string; encryptedData?: string };
type RowTable = Table<Row, string>;
type Blob = StorageValue<unknown> & { rows?: unknown };

/** What this tab knows to be on disk under one store name. */
interface Saved {
  /** The store's row exactly as stored; a different one means someone else wrote. */
  main: string;
  /** Row id of each stored entry. */
  ids: Map<object, string>;
  /** Entry rows no list refers to may exist (after a restore or a broken-off write). */
  sweep: boolean;
}

export interface EntryRowsPlan {
  /** JSON of the store's own row. */
  json: string;
  ids: Map<object, string>;
}

const entryPrefix = (name: string) => `${name}#`;

export function createEntryRows(field: string, getTable: () => unknown) {
  const table = () => getTable() as RowTable;
  const saved = new Map<string, Saved>();
  /** Row id per entry for the session, so a write that is tried again fills the same rows. */
  const rowIds = new WeakMap<object, string>();

  const rowIdOf = (name: string, entry: object): string => {
    const id = rowIds.get(entry) ?? `${entryPrefix(name)}${uuidv4()}`;
    rowIds.set(entry, id);
    return id;
  };

  /** Entry rows of `name` that `keep` does not mention. */
  const strayRows = async (name: string, keep: ReadonlySet<string>): Promise<string[]> => {
    const all = await table().toCollection().primaryKeys();
    // The list itself could not be read and was set aside: keep what it lists.
    if (all.some((id) => id.startsWith(`${name}__`) && isQuarantineRow(id))) return [];
    return all.filter(
      (id) => id.startsWith(entryPrefix(name)) && !isQuarantineRow(id) && !keep.has(id)
    );
  };

  return {
    /** Split `value` into the store's row and its entries. Touches nothing on disk. */
    plan(name: string, value: StorageValue<unknown>): EntryRowsPlan {
      const state = value.state as Record<string, unknown>;
      const entries = Array.isArray(state[field]) ? (state[field] as object[]) : [];
      const ids = new Map(entries.map((entry) => [entry, rowIdOf(name, entry)]));
      const rows = entries.map((entry) => ids.get(entry));
      return { json: JSON.stringify({ ...value, state: { ...state, [field]: [] }, rows }), ids };
    },

    /**
     * Store a plan. The store's row changes in the same transaction as the last
     * entry rows, so it never lists a row that is not there. Returns false when
     * `mayWrite` said no on the way; nothing the user sees changed then.
     */
    async commit(
      name: string,
      plan: EntryRowsPlan,
      main: string,
      seal: (json: string) => Promise<string>,
      mayWrite: () => boolean
    ): Promise<boolean> {
      const base = saved.get(name);
      const trusted = base !== undefined && (await table().get(name))?.encryptedData === base.main;
      const fresh = [...plan.ids].filter(([entry]) => !trusted || !base.ids.has(entry));
      const keep = new Set(plan.ids.values());
      if (trusted && base.sweep) {
        // First, so that attempts broken off before do not add up on a full disk.
        const listed = new Set([...keep, ...base.ids.values()]);
        await table().bulkDelete(await strayRows(name, listed));
        base.sweep = false;
      }
      let last: Row[] = [];
      for (let i = 0; i < fresh.length; i += CHUNK) {
        const chunk = await Promise.all(
          fresh
            .slice(i, i + CHUNK)
            .map(async ([entry, id]) => createStorageRecord(id, await seal(JSON.stringify(entry))))
        );
        if (!mayWrite()) return false;
        if (i + CHUNK >= fresh.length) {
          last = chunk;
          break;
        }
        if (base) base.sweep = true;
        await table().bulkPut(chunk);
      }
      if (!mayWrite()) return false;

      await table().db.transaction('rw', table(), async () => {
        await table().bulkPut([...last, createStorageRecord(name, main)]);
        const gone = trusted
          ? [...base.ids.values()].filter((id) => !keep.has(id))
          : await strayRows(name, keep);
        if (gone.length > 0) await table().bulkDelete(gone);
      });
      saved.set(name, { main, ids: plan.ids, sweep: false });
      return true;
    },

    /**
     * Put the entries back into a store's row that was just read. A row written
     * before entries had their own rows is returned as it is. `remember` is off
     * for a read without side effects.
     */
    async load(
      name: string,
      blob: StorageValue<unknown>,
      main: string,
      open: (stored: string) => Promise<string>,
      remember: boolean
    ): Promise<{ value: StorageValue<unknown>; unreadable: number }> {
      const { rows, ...value } = blob as Blob;
      if (!Array.isArray(rows)) {
        if (remember) saved.set(name, { main, ids: new Map(), sweep: true });
        return { value: blob, unreadable: 0 };
      }
      const wanted = rows.filter((id): id is string => typeof id === 'string');
      const entries: unknown[] = [];
      const ids = new Map<object, string>();
      let unreadable = 0;
      for (let i = 0; i < wanted.length; i += CHUNK) {
        const found = await table().bulkGet(wanted.slice(i, i + CHUNK));
        const opened = await Promise.all(
          found.map(async (row) => {
            if (!row?.encryptedData) return undefined;
            let suffix = QUARANTINE_SUFFIX;
            try {
              const json = await open(row.encryptedData);
              suffix = UNPARSEABLE_SUFFIX;
              const entry: unknown = JSON.parse(json);
              if (typeof entry !== 'object' || entry === null) throw new Error('not an entry');
              return { id: row.id, entry };
            } catch {
              unreadable++;
              // The row is the only copy: fail the read, which blocks writes to this store.
              if (remember && !(await quarantineRow(table(), row.id, suffix, row.encryptedData)))
                throw new Error(`Could not set aside unreadable entry ${row.id}`);
              return undefined;
            }
          })
        );
        for (const row of opened) {
          if (!row) continue;
          entries.push(row.entry);
          ids.set(row.entry, row.id);
          rowIds.set(row.entry, row.id);
        }
      }
      if (remember) saved.set(name, { main, ids, sweep: true });
      const state = { ...(value.state as Record<string, unknown>), [field]: entries };
      return { value: { ...value, state }, unreadable };
    },

    /** Delete every entry row of `name` (its own row is the caller's). */
    async clear(name: string): Promise<void> {
      saved.delete(name);
      const all = await table().toCollection().primaryKeys();
      await table().bulkDelete(
        all.filter((id) => id.startsWith(entryPrefix(name)) && !isQuarantineRow(id))
      );
    },
  };
}
