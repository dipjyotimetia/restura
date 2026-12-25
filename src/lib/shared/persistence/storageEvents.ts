/**
 * Window events + latched flags for persistence problems the user must be told
 * about. Kept dependency-free so database.ts, dexie-storage.ts and the notice
 * component can all import it without cycles. Stores hydrate at module load,
 * before any listener mounts, so each signal is also latched and readable on mount.
 */

/** A row could not be decrypted and was reset to defaults (original kept as a backup). */
export const STORAGE_QUARANTINE_EVENT = 'restura:storage-data-reset';
/** Another tab/window wrote a persisted store this tab has loaded; this tab must reload. */
export const STORAGE_PEER_CHANGED_EVENT = 'restura:storage-peer-changed';
/** The IndexedDB connection was closed (schema upgrade in another tab); writes would fail. */
export const STORAGE_DB_CLOSED_EVENT = 'restura:storage-db-closed';

/** A saved row could not be read (not a key problem), so its store started empty. */
export const STORAGE_READ_FAILED_EVENT = 'restura:storage-read-failed';
/** Writes started or stopped failing; see {@link isSaveFailing}. */
export const STORAGE_SAVE_STATE_EVENT = 'restura:storage-save-state';

const quarantined = new Set<string>();
const peerChanged = new Set<string>();
let dbClosed = false;
let readFailure = false;
let databaseCreated = false;
let saveFailing = false;

function emit(type: string, detail?: unknown): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(type, { bubbles: true, detail }));
}

export function signalQuarantine(name: string): void {
  quarantined.add(name);
  emit(STORAGE_QUARANTINE_EVENT, { name });
}

export function signalPeerChanged(key: string): void {
  peerChanged.add(key);
  emit(STORAGE_PEER_CHANGED_EVENT, { key });
}

export function signalDbClosed(): void {
  dbClosed = true;
  emit(STORAGE_DB_CLOSED_EVENT);
}

export function signalReadFailed(): void {
  readFailure = true;
  emit(STORAGE_READ_FAILED_EVENT);
}

/** The database did not exist, or the browser just replaced a damaged one by an empty one. */
export function signalDatabaseCreated(): void {
  databaseCreated = true;
}

/** True once per created database. */
export function takeDatabaseCreated(): boolean {
  const created = databaseCreated;
  databaseCreated = false;
  return created;
}

/** Announces changes only, so a long outage is one notice. */
export function signalSaveState(failing: boolean): void {
  if (failing === saveFailing) return;
  saveFailing = failing;
  emit(STORAGE_SAVE_STATE_EVENT);
}

export const getQuarantinedStores = (): string[] => [...quarantined];
export const hasPeerChanged = (): boolean => peerChanged.size > 0;
export const isDbClosed = (): boolean => dbClosed;
export const hasReadFailure = (): boolean => readFailure;
export const isSaveFailing = (): boolean => saveFailing;

/** Test-only. */
export function __resetStorageEventsForTests(): void {
  quarantined.clear();
  peerChanged.clear();
  dbClosed = false;
  readFailure = false;
  databaseCreated = false;
  saveFailing = false;
}
