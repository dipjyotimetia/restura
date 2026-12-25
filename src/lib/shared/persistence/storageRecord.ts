/** The rows the Dexie adapters write, and the backup copies of rows they cannot load. */

// Suffix for the backup key holding an undecryptable row's original ciphertext.
// Quarantining (vs. deleting) keeps the data recoverable if the key is later
// fixed; getItem never reads this key, so it doesn't reintroduce the error loop.
export const QUARANTINE_SUFFIX = '__undecryptable';
// Same idea for a row that decrypted (or was plaintext) but is not valid JSON.
// The backup holds the row exactly as stored (still ciphertext when encrypted).
export const UNPARSEABLE_SUFFIX = '__unparseable';

export const isQuarantineRow = (id: unknown): boolean =>
  typeof id === 'string' && (id.includes(QUARANTINE_SUFFIX) || id.includes(UNPARSEABLE_SUFFIX));

/**
 * Create a record with all required fields for any table
 */
export function createStorageRecord(id: string, encryptedData: string) {
  return {
    id,
    name: id,
    updatedAt: Date.now(),
    encryptedData,
    // Additional fields with defaults for tables that need them
    timestamp: Date.now(),
    method: '',
    url: '',
    domain: '',
    path: '',
    workflowId: '',
    status: 'pending' as const,
    directoryPath: '',
    lastSynced: Date.now(),
  };
}

export type StorageRecord = ReturnType<typeof createStorageRecord>;

interface QuarantineTable {
  get: (id: string) => PromiseLike<unknown>;
  put: (record: StorageRecord) => PromiseLike<unknown>;
  delete: (id: string) => PromiseLike<unknown>;
}

/**
 * Move a row the store cannot load to a backup key and free the live row, so
 * the store hydrates to defaults without the next write destroying the data.
 * Never overwrites an existing backup: the first keeps the plain name, later
 * ones are timestamped. Returns false if the backup could not be made.
 */
export async function quarantineRow(
  table: QuarantineTable,
  name: string,
  suffix: string,
  raw: string
): Promise<boolean> {
  try {
    const baseKey = `${name}${suffix}`;
    const backupKey = (await table.get(baseKey)) ? `${baseKey}.${Date.now()}` : baseKey;
    await table.put(createStorageRecord(backupKey, raw));
    await table.delete(name);
    return true;
  } catch {
    return false;
  }
}
