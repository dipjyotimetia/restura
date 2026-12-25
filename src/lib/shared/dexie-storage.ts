/**
 * Dexie storage adapter for Zustand persist middleware
 * Provides IndexedDB storage for offline-first persistence. Electron records
 * are encrypted; web records are plaintext until the optional passphrase UI ships.
 */

import type { PersistStorage, StorageValue } from 'zustand/middleware';
import { db } from './database';
import { decryptValue, encryptValue, isEncrypted, resetEncryptionCaches } from './encryption';
import { resetKeyProviderCache, StorageKeyUnavailableError } from './keyProvider';
import {
  type BackupPreview,
  type BackupRow,
  buildBackupV2,
  openBackup,
  previewBackup,
  serializeBackup,
} from './persistence/backup';
import { createEntryRows } from './persistence/entryRows';
import {
  captureWriteGate,
  hydrationAllows,
  registerGatedStorage,
  resetHydrationGateForTests,
  trackHydrationRead,
  type WriteGate,
} from './persistence/hydrationGate';
import { trackPersistWrite } from './persistence/pendingWrites';
import { signalQuarantine } from './persistence/storageEvents';
import {
  activeKeyProvider,
  getEncryptionKey,
  resetCachedEncryptionKey,
  signalKeyUnavailable,
} from './persistence/storageKey';
import {
  createStorageRecord,
  isQuarantineRow,
  QUARANTINE_SUFFIX,
  quarantineRow,
  UNPARSEABLE_SUFFIX,
} from './persistence/storageRecord';
import { createUnchangedWrites } from './persistence/unchangedWrites';
import { getPersistedStoreVersions } from './persistence/versionRegistry';
import {
  broadcastWrite,
  clearPeerStale,
  isPeerStale,
  isPersistenceFrozen,
  listenForPeerWrites,
  peerWriteGeneration,
  resetWriteCoordinationForTests,
  rowWriteBlockReason,
  serializedWrite,
} from './persistence/writeCoordination';
import { getElectronAPI, isElectron } from './platform';

/**
 * Every persisted table. Each gets an encrypted adapter in `dexieStorageAdapters`
 * (AI Lab, eval and arena tables are Electron-only in practice; all hold
 * provider configs or user content, so all are encrypted).
 */
const STORAGE_TABLES = [
  'collections',
  'environments',
  'history',
  'settings',
  'cookies',
  'workflows',
  'fileCollections',
  'requestTabs',
  'websocketConnections',
  'sseConnections',
  'mcpConnections',
  'kafkaConnections',
  'mqttConnections',
  'socketioConnections',
  'console',
  'graphqlSchemas',
  'protoFiles',
  'aiChat',
  'aiLab',
  'evalRuns',
  'arenaRuns',
  'collectionRuns',
  'globals',
  'shareLinks',
  'sidebarTree',
] as const;

/** Valid table names for storage */
type StorageTableName = (typeof STORAGE_TABLES)[number];

/**
 * Storage adapter configuration
 */
export interface DexieStorageConfig {
  /** Table name in the database */
  tableName: StorageTableName;
  /** Whether to encrypt the stored data */
  encrypt?: boolean;
  /** List in the state that gets one row per entry (see persistence/entryRows). */
  entryList?: string;
}

/** Test-only: forget all coordination state. */
export function __resetDexieStorageStateForTests(): void {
  resetCachedEncryptionKey();
  resetEncryptionCaches();
  resetWriteCoordinationForTests();
  readFailed.clear();
  resetHydrationGateForTests();
}

export { readPersistedItem } from './persistence/hydrationGate';
export {
  isStorageKeyUnavailable,
  STORAGE_KEY_UNAVAILABLE_EVENT,
} from './persistence/storageKey';
export {
  freezePersistence,
  isPersistenceFrozen,
  registerPeerRehydrator,
  unfreezePersistence,
} from './persistence/writeCoordination';

/**
 * Get table by name with proper typing
 */
function getTable(tableName: StorageTableName) {
  return db[tableName];
}

/**
 * Explicit persistence seam for callers that must surface write failures.
 * Unlike Zustand's best-effort adapter this deliberately propagates quota,
 * encryption, and IndexedDB errors to its caller.
 */
export async function setDexieStorageItemStrict(
  tableName: StorageTableName,
  name: string,
  value: unknown,
  encrypt = true
): Promise<void> {
  if (isPersistenceFrozen()) {
    throw new Error('Storage is being reset or restored; this write was not saved.');
  }
  const jsonString = JSON.stringify(value);
  let dataToStore = jsonString;
  const provider = activeKeyProvider();
  if (encrypt && provider?.isEncrypted() !== false) {
    dataToStore = await encryptValue(jsonString, await getEncryptionKey());
  }
  await getTable(tableName).put(createStorageRecord(name, dataToStore));
}

/** Read counterpart to setDexieStorageItemStrict that propagates storage and
 * decryption failures. Focused repositories use this when a failed hydration
 * must be observable rather than silently converted to an empty store. */
export async function getDexieStorageItemStrict<T>(
  tableName: StorageTableName,
  name: string,
  encrypt = true
): Promise<T | null> {
  if (typeof window === 'undefined') return null;
  const record = (await getTable(tableName).get(name)) as { encryptedData?: string } | undefined;
  if (!record?.encryptedData) return null;
  let jsonString = record.encryptedData;
  if (encrypt && isEncrypted(jsonString)) {
    jsonString = await decryptValue(jsonString, await getEncryptionKey());
  }
  return JSON.parse(jsonString) as T;
}

/**
 * Names (`table/name`) whose most recent read FAILED (transient IndexedDB error,
 * unreadable key) as opposed to finding nothing. getItem reports both as null so
 * the store hydrates defaults, but persist then writes those defaults on the next
 * state change — destroying the real row. setItem refuses to write a name in this
 * set until a later read of it succeeds.
 */
const readFailed = new Set<string>();

/**
 * Create a Dexie storage adapter for Zustand persist middleware
 * Stores data in IndexedDB, encrypting only when the active KeyProvider does.
 */
export function createDexieStorage<T = unknown>(config: DexieStorageConfig): PersistStorage<T> {
  const { tableName, encrypt = true, entryList } = config;
  const failKey = (name: string) => `${tableName}/${name}`;
  const entryRows = entryList ? createEntryRows(entryList, () => getTable(tableName)) : undefined;
  const openText = async (stored: string): Promise<string> =>
    encrypt && isEncrypted(stored) ? decryptValue(stored, await getEncryptionKey()) : stored;

  const read = async (name: string): Promise<StorageValue<T> | null> => {
    if (typeof window === 'undefined') return null;

    try {
      const table = getTable(tableName);
      const record = (await table.get(name)) as { encryptedData?: string } | undefined;
      // The read itself succeeded: a missing row is genuinely "no data".
      readFailed.delete(failKey(name));
      // We now hold what is on disk, so a prior peer-stale mark is resolved.
      clearPeerStale(failKey(name));

      if (!record?.encryptedData) return null;

      let jsonString = record.encryptedData;

      // Decrypt if necessary
      if (encrypt && isEncrypted(jsonString)) {
        const encryptionKey = await getEncryptionKey();
        try {
          jsonString = await decryptValue(jsonString, encryptionKey);
        } catch {
          // The ciphertext can't be decrypted with the current key. This is
          // usually data written under an old/rotated key, but a transient or
          // partial-write corruption is INDISTINGUISHABLE here — so do NOT
          // hard-delete (that would irreversibly destroy recoverable data on a
          // one-off bad read). Instead QUARANTINE: move the ciphertext to a
          // backup key and free the live row so the store hydrates to defaults
          // and re-persists under the current key (stops the per-reload error
          // loop) while keeping the original recoverable if the key is fixed.
          console.warn(
            `[dexie-storage] "${name}" could not be decrypted with the current key; ` +
              `quarantining to "${name}${QUARANTINE_SUFFIX}" and resetting to defaults. ` +
              `If this is unexpected, the original ciphertext is preserved for recovery.`
          );
          // `jsonString` still holds the original ciphertext (the failed
          // assignment above never completed). If the backup can't be made,
          // the live row is the only copy: block writes to it like a failed read.
          if (!(await quarantineRow(getTable(tableName), name, QUARANTINE_SUFFIX, jsonString))) {
            readFailed.add(failKey(name));
          }
          // The store is about to hydrate empty: tell the user why.
          signalQuarantine(name);
          return null;
        }
      }

      // Parse and return — guard against corrupted/partial writes that would
      // otherwise throw and surface as an unhandled rejection in the persist
      // middleware. A parse failure is quarantined exactly like a decrypt
      // failure: returning null alone would let the store's next write replace
      // the row with defaults and destroy it.
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonString);
      } catch (err) {
        console.error(
          `[dexie-storage] rehydration JSON parse failed for ${name}; quarantining to ` +
            `"${name}${UNPARSEABLE_SUFFIX}" and resetting to defaults:`,
          // Name only: a SyntaxError message can quote a snippet of the stored state.
          err instanceof Error ? err.name : 'unknown error'
        );
        // Back up the row as stored (ciphertext when encrypted), never the
        // decrypted text: the backup must not be less protected than the row.
        if (
          !(await quarantineRow(
            getTable(tableName),
            name,
            UNPARSEABLE_SUFFIX,
            record.encryptedData
          ))
        ) {
          readFailed.add(failKey(name));
        }
        signalQuarantine(name);
        return null;
      }
      if (!entryRows) return parsed as StorageValue<T>;
      const { value, unreadable } = await entryRows.load(
        name,
        parsed as StorageValue<unknown>,
        record.encryptedData,
        openText,
        true
      );
      if (unreadable > 0) signalQuarantine(name);
      return value as StorageValue<T>;
    } catch (error) {
      readFailed.add(failKey(name));
      signalKeyUnavailable(error);
      console.error(`Failed to get item ${name} from Dexie:`, error);
      return null;
    }
  };

  /**
   * True when a peer wrote the row after this change was issued: the change is
   * dropped (last writer wins; the peer rehydrate replaces memory, see
   * writeCoordination `registerPeerRehydrator`).
   */
  const supersededByPeer = (name: string, generation: number): boolean =>
    generation !== peerWriteGeneration(failKey(name));

  /**
   * Side-effect-free read for non-hydration callers (readPersistedItem): no
   * hydration entry, no quarantine, no read-failure bookkeeping.
   */
  const peek = async (name: string): Promise<StorageValue<T> | null> => {
    if (typeof window === 'undefined') return null;
    try {
      const record = (await getTable(tableName).get(name)) as
        | { encryptedData?: string }
        | undefined;
      if (!record?.encryptedData) return null;
      const parsed = JSON.parse(await openText(record.encryptedData)) as StorageValue<T>;
      if (!entryRows) return parsed;
      const loaded = await entryRows.load(name, parsed, record.encryptedData, openText, false);
      return loaded.value as StorageValue<T>;
    } catch {
      return null;
    }
  };

  const unchanged = createUnchangedWrites(() => getTable(tableName));
  const write = async (
    name: string,
    value: StorageValue<T>,
    echo: boolean,
    generation: number
  ): Promise<void> => {
    try {
      const plan = entryRows?.plan(name, value);
      const jsonString = plan ? plan.json : JSON.stringify(value);
      if (await unchanged.alreadyStored(name, jsonString)) return;

      // Encrypt only if configured AND the active provider actually encrypts
      // (PlaintextKeyProvider does not). getItem tolerates plaintext rows: it
      // gates decryption on the "ENC:" prefix (encryption.ts isEncrypted()).
      const encrypts = encrypt && activeKeyProvider()?.isEncrypted() !== false;
      const seal = async (json: string): Promise<string> =>
        encrypts ? encryptValue(json, await getEncryptionKey()) : json;
      const dataToStore = await seal(jsonString);

      // A freeze or peer change can land while we were encrypting.
      const mayWrite = () =>
        !isPersistenceFrozen() &&
        !isPeerStale(failKey(name)) &&
        rowWriteBlockReason(failKey(name)) === undefined &&
        !supersededByPeer(name, generation);
      if (!mayWrite()) return;
      if (!(entryRows && plan)) {
        await getTable(tableName).put(createStorageRecord(name, dataToStore));
      } else if (!(await entryRows.commit(name, plan, dataToStore, seal, mayWrite))) return;
      unchanged.remember(name, jsonString, dataToStore);
      broadcastWrite(tableName, name, echo);
    } catch (error) {
      // Log and swallow — persistence is best-effort. Re-throwing escapes
      // zustand's persist middleware as an unhandled rejection in test
      // environments without IndexedDB (jsdom + fake-indexeddb races on
      // module-load cookie hydration). Mirrors getItem/removeItem above.
      if (
        error instanceof Error &&
        (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED')
      ) {
        window.dispatchEvent(new CustomEvent('restura:storage-quota-exceeded', { bubbles: true }));
      }
      signalKeyUnavailable(error);
      console.error(`Failed to set item ${name} in Dexie:`, error);
    }
  };

  /** One queued change; `value: null` is a delete. Its gate travels with it (never shared). */
  type PendingChange = { value: StorageValue<T> | null; gate: WriteGate };
  const applyTo =
    (name: string) =>
    ({ value, gate }: PendingChange): Promise<void> =>
      value === null
        ? remove(name, gate.echo, gate.generation)
        : write(name, value, gate.echo, gate.generation);

  const remove = async (name: string, echo: boolean, generation: number): Promise<void> => {
    try {
      if (
        isPersistenceFrozen() ||
        isPeerStale(failKey(name)) ||
        rowWriteBlockReason(failKey(name)) !== undefined ||
        supersededByPeer(name, generation)
      ) {
        return;
      }
      await getTable(tableName).delete(name);
      await entryRows?.clear(name);
      broadcastWrite(tableName, name, echo);
    } catch (error) {
      console.error(`Failed to remove item ${name} from Dexie:`, error);
    }
  };

  /**
   * Shared gate for setItem/removeItem. Returns false when the change must not
   * reach disk. Pre-hydration snapshots are handled by `hydrationAllows`
   * (persistence/hydrationGate), checked against the gate captured when the
   * snapshot was issued.
   */
  const mayChange = async (
    name: string,
    op: 'write' | 'remove',
    gate: WriteGate
  ): Promise<boolean> => {
    if (!(await hydrationAllows(failKey(name), op, gate))) return false;
    if (isPersistenceFrozen()) return false;
    const blocked = rowWriteBlockReason(failKey(name));
    if (blocked) {
      console.warn(`[dexie-storage] not changing "${name}": ${blocked}`);
      return false;
    }
    if (isPeerStale(failKey(name))) {
      console.warn(
        `[dexie-storage] not changing "${name}": another tab changed it, so this tab's ` +
          `copy is stale and would overwrite the newer data. Reload to continue.`
      );
      return false;
    }

    if (op === 'write' && readFailed.has(failKey(name))) {
      console.error(
        `[dexie-storage] not writing "${name}": its last read failed, so the in-memory ` +
          `state may be defaults and would overwrite the persisted data. Reload to retry.`
      );
      return false;
    }
    return true;
  };

  const setGated = async (name: string, value: StorageValue<T>, gate: WriteGate) => {
    if (typeof window === 'undefined') return;
    if (!(await mayChange(name, 'write', gate))) return;
    await serializedWrite<PendingChange>(failKey(name), { value, gate }, applyTo(name));
  };

  const removeNow = async (name: string): Promise<void> => {
    if (typeof window === 'undefined') return;
    const gate = captureWriteGate(failKey(name));
    if (!(await mayChange(name, 'remove', gate))) return;
    // Same queue as writes, so a delete cannot be overtaken by an older write.
    await serializedWrite<PendingChange>(failKey(name), { value: null, gate }, applyTo(name));
  };

  const storage: PersistStorage<T> = {
    // The zustand persist hydration read (see persistence/hydrationGate):
    // writes for this name are gated on it. Other readers use readPersistedItem.
    getItem: (name: string): Promise<StorageValue<T> | null> => {
      listenForPeerWrites();
      const pending = read(name);
      trackHydrationRead(failKey(name), pending);
      return pending;
    },

    // The gate is captured at issue time: the hydration read in flight, the
    // peer-write generation, and whether this is a peer rehydrate's echo.
    setItem: (name: string, value: StorageValue<T>): Promise<void> =>
      trackPersistWrite(setGated(name, value, captureWriteGate(failKey(name)))),

    removeItem: (name: string): Promise<void> => trackPersistWrite(removeNow(name)),
  };
  registerGatedStorage(storage, {
    capture: (name) => captureWriteGate(failKey(name)),
    setItem: (name, value, gate) => trackPersistWrite(setGated(name, value, gate)),
    peek,
  });
  return storage;
}

/**
 * Pre-configured storage adapters for each store type
 */
export const dexieStorageAdapters = Object.fromEntries(
  STORAGE_TABLES.map((tableName) => [
    tableName,
    () =>
      createDexieStorage({
        tableName,
        encrypt: true,
        ...(tableName === 'history' && { entryList: 'history' }),
      }),
  ])
) as Record<StorageTableName, () => PersistStorage<unknown>>;

/**
 * Check if Dexie storage is available and healthy
 */
export async function checkDexieStorageHealth(): Promise<{
  available: boolean;
  healthy: boolean;
  error?: string;
}> {
  if (typeof window === 'undefined') {
    return { available: false, healthy: false, error: 'Not in browser environment' };
  }

  try {
    if (!('indexedDB' in window)) {
      return { available: false, healthy: false, error: 'IndexedDB not available' };
    }

    // Try to open the database
    await db.open();

    // Check if we can read/write
    await db.metadata.put({ key: 'health-check', value: Date.now().toString() });
    const result = await db.metadata.get('health-check');
    await db.metadata.delete('health-check');

    if (!result) {
      return { available: true, healthy: false, error: 'Read/write test failed' };
    }

    return { available: true, healthy: true };
  } catch (error) {
    return {
      available: true,
      healthy: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Clear all Dexie storage (for logout/reset)
 */
export async function clearDexieStorage(): Promise<void> {
  await db.clearAllData();
  // Drop both key caches before the stores are wiped and again after: a
  // persist write that lands while store.clear() is in flight must not be
  // encrypted with the key that is being deleted.
  resetEncryptionKeyCaches();
  if (isElectron()) {
    const api = getElectronAPI();
    if (api) {
      // Dexie must be cleared first: store.clear removes the key used to
      // decrypt its records. Then wipe every separate desktop secret store.
      await Promise.all([
        api.store.clear(),
        api.secrets.clear(),
        api.externalSecrets?.clear(),
        api.vault.clear(),
      ]);
    }
  }
  resetEncryptionKeyCaches();
}

/** Forget the Dexie-level key and the provider's; the next write re-reads it. */
function resetEncryptionKeyCaches(): void {
  resetCachedEncryptionKey();
  resetKeyProviderCache();
  resetEncryptionCaches();
}

/**
 * Get Dexie storage statistics
 */
export async function getDexieStorageStats(): Promise<{
  totalRecords: number;
  tables: Record<string, number>;
  estimatedSize: number;
  formattedSize: string;
}> {
  const stats = await db.getStorageStats();

  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / k ** i).toFixed(2))} ${sizes[i]}`;
  };

  return {
    ...stats,
    formattedSize: formatBytes(stats.estimatedSize),
  };
}

/**
 * Export all data for backup. Encrypted rows are decrypted with the current
 * key so the file is portable. Without a passphrase the file is plaintext (the
 * caller must warn); with one the whole file is AES-GCM encrypted.
 *
 * Backup rows carry each store's payload as DECRYPTED JSON (older backups held
 * ciphertext under a per-install key and were unrestorable after a reset).
 * Secrets are not in these rows: stores persist `SecretRef` handles (ADR-0007)
 * and real secrets live in the safeStorage/electron-store vaults, which a
 * backup never touches. On Electron the stores are the same Dexie tables as on
 * the web (rows encrypted under the safeStorage key), so this export covers
 * desktop too. File layout, manifest and encryption: ./persistence/backup.
 */
export async function exportDexieData(options: { passphrase?: string } = {}): Promise<string> {
  const raw = await db.exportAllData();
  const data: Record<string, BackupRow[]> = {};
  let key: string | null = null;
  for (const [table, rows] of Object.entries(raw.data)) {
    const out: BackupRow[] = [];
    for (const row of rows.map((record): BackupRow => ({ ...record }))) {
      // Quarantined ciphertext is unreadable by definition and not user data.
      if (isQuarantineRow(row.id)) continue;
      if (typeof row.encryptedData === 'string' && isEncrypted(row.encryptedData)) {
        try {
          key ??= await getEncryptionKey();
          out.push({ ...row, encryptedData: await decryptValue(row.encryptedData, key) });
        } catch {
          throw new Error(
            `Export aborted: "${table}/${row.id}" could not be decrypted with this ` +
              `installation's key, so the backup would not be restorable. Nothing was exported.`
          );
        }
      } else {
        out.push(row);
      }
    }
    data[table] = out;
  }
  const doc = await buildBackupV2(data, {
    appVersion: import.meta.env?.VITE_APP_VERSION || '0.0.0',
    now: new Date(raw.exportedAt),
  });
  return serializeBackup(doc, options.passphrase);
}

/**
 * Read a backup and describe what restoring it would do, without writing.
 * Throws `BackupError` for a wrong passphrase, a tampered or truncated file.
 */
export async function inspectDexieBackup(
  backupJson: string,
  options: { passphrase?: string } = {}
): Promise<BackupPreview> {
  return previewBackup(
    await openBackup(backupJson, options.passphrase),
    getPersistedStoreVersions()
  );
}

/**
 * Import data from backup. Accepts v2 (plain or encrypted) and the older v1
 * formats. The file is parsed, decrypted and integrity-checked first; every
 * v1 encrypted row is decrypt-checked BEFORE anything is written: a backup
 * made under a different key is refused with a clear error instead of being
 * imported, quarantined and reloaded empty. Rows are re-encrypted under this
 * installation's key where it encrypts.
 */
export async function importDexieData(
  backupJson: string,
  options: { passphrase?: string } = {}
): Promise<void> {
  const opened = await openBackup(backupJson, options.passphrase);
  const preview = previewBackup(opened, getPersistedStoreVersions());
  if (preview.blocker) throw new Error(`${preview.blocker} Nothing was imported.`);

  const provider = activeKeyProvider();
  const encryptOnWrite = provider?.isEncrypted() !== false;
  const rows = Object.entries(opened.stores).flatMap(([table, list]) =>
    list.map((row) => ({ table, row }))
  );

  // Phase 1: prove every legacy ciphertext row is readable. No writes yet.
  const plain = new Map<BackupRow, string>();
  let key: string | null = null;
  const undecryptable: string[] = [];
  for (const { table, row } of rows) {
    if (typeof row.encryptedData !== 'string' || isQuarantineRow(row.id)) continue;
    if (isEncrypted(row.encryptedData)) {
      try {
        key ??= await getEncryptionKey();
        plain.set(row, await decryptValue(row.encryptedData, key));
      } catch (error) {
        if (error instanceof StorageKeyUnavailableError) {
          throw new Error(
            'Saved data is locked (the OS keychain is unavailable). Nothing was imported.'
          );
        }
        undecryptable.push(`${table}/${row.id}`);
      }
    } else {
      plain.set(row, row.encryptedData);
    }
  }
  if (undecryptable.length > 0) {
    throw new Error(
      `This backup is encrypted with a key that is not available here (${undecryptable.length} ` +
        `row${undecryptable.length === 1 ? '' : 's'}, e.g. ${undecryptable[0]}). It was made by an ` +
        `older version on a different installation or before data was cleared, so it cannot be ` +
        `restored. Nothing was imported and your current data is unchanged.`
    );
  }

  // Phase 2: build the rows to write, re-encrypting where this install encrypts.
  const data: Record<string, BackupRow[]> = {};
  for (const { table, row } of rows) {
    const text = plain.get(row);
    let stored: BackupRow = row;
    if (text !== undefined) {
      let encryptedData = text;
      if (encryptOnWrite) {
        key ??= await getEncryptionKey();
        encryptedData = await encryptValue(text, key);
      }
      stored = { ...row, encryptedData };
    }
    const tableRows = data[table] ?? [];
    tableRows.push(stored);
    data[table] = tableRows;
  }

  await db.importAllData({ version: 0, data: data as never });
}

/**
 * Secure delete with overwrite (for privacy)
 */
export async function secureDeleteRecord(tableName: StorageTableName, id: string): Promise<void> {
  try {
    const table = getTable(tableName);

    // Overwrite with random data before deleting
    const randomData = crypto.getRandomValues(new Uint8Array(1024));
    const overwriteData = Array.from(randomData)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const record = createStorageRecord(id, overwriteData);
    await table.put(record);

    await table.delete(id);
  } catch (error) {
    console.error(`Failed to secure delete ${id} from ${tableName}:`, error);
    throw error;
  }
}

// Every persisted table holds encrypted data (all dexieStorageAdapters set
// encrypt: true), so secure-delete overwrites all of them. Derived from the
// adapter registry rather than hand-listed so a newly-added table can't silently
// escape the overwrite and leak recoverable ciphertext.
const ENCRYPTED_TABLES = Object.keys(dexieStorageAdapters) as StorageTableName[];

/**
 * Securely wipe all data: overwrite every record in every encrypted table with
 * random bytes (so freed IndexedDB pages can't yield recoverable ciphertext),
 * then clear the database. Overwrites in one bulk write per table; the actual
 * deletion + key-cache reset is deferred to {@link clearDexieStorage}.
 */
export async function secureDeleteAllDexieData(): Promise<void> {
  for (const tableName of ENCRYPTED_TABLES) {
    const ids = (await getTable(tableName).toCollection().primaryKeys()) as string[];
    // Overwrite a table's records concurrently; tables stay sequential to bound
    // peak memory. clearDexieStorage then does the final wipe + key-cache reset.
    await Promise.all(ids.map((id) => secureDeleteRecord(tableName, id)));
  }
  await clearDexieStorage();
}
