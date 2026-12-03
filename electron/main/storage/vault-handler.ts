/**
 * pm.vault backing store (Phase D).
 *
 * A user-named async key-value secret store that Postman v12 exposes as
 * `pm.vault.get/set/unset`. Distinct from the UUID-keyed
 * `secret-handle-store.ts` so a user-chosen vault key (e.g. "AWS_KEY")
 * cannot collide with an internally-generated handle UUID, and so we can
 * extend the vault later with its own access-control surface (per-script
 * confirmation toggle) without touching the auth-handle path.
 *
 * Same encryption envelope as the handle store: electron-store + a key
 * derived via `getOrCreateEncryptedKey` (which prefers the OS keychain
 * via safeStorage and falls back to a 0o600 file with a loud warning).
 *
 * The renderer reaches this through IPC; the channels are validated with
 * Zod in `ipc-validators.ts`. No `vault:resolve`-style escape hatch
 * exists — the only consumer of plaintext values is the renderer-side
 * `pm.vault.get` binding inside the QuickJS sandbox.
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { createValidatedHandler, NoInputSchema } from '../ipc/ipc-validators';
import { getOrCreateEncryptedKey } from '../security/encrypted-key';
import { VAULT_STORE_KEY } from '../security/store-keys';
import { createResilientStore } from './resilient-store';

interface VaultRecord {
  value: string;
  updatedAt: number;
}

interface VaultStoreShape {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
  delete: (key: string) => void;
  clear: () => void;
  has: (key: string) => boolean;
  store: Record<string, unknown>;
}

/**
 * electron-store resolves keys as dot-notation paths, so `a.b` and `a` would
 * collide (setting `a` overwrote the `{ b }` subtree of `a.b`). All entries now
 * live in ONE fixed top-level key as `[name, record]` pairs, so user-chosen
 * names never reach path parsing (and `__proto__` is just a string in a pair).
 */
const ENTRIES_KEY = 'vaultEntries';
type VaultEntries = Array<[string, VaultRecord]>;

function isVaultRecord(v: unknown): v is VaultRecord {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as VaultRecord).value === 'string' &&
    typeof (v as VaultRecord).updatedAt === 'number'
  );
}

function readEntries(store: VaultStoreShape): Map<string, VaultRecord> {
  const raw = store.get(ENTRIES_KEY);
  const out = new Map<string, VaultRecord>();
  if (Array.isArray(raw)) {
    for (const pair of raw) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && isVaultRecord(pair[1])) {
        out.set(pair[0], pair[1]);
      }
    }
  }
  return out;
}

function writeEntries(store: VaultStoreShape, entries: Map<string, VaultRecord>): void {
  store.set(ENTRIES_KEY, Array.from(entries) as VaultEntries);
}

/** Flatten the legacy nested layout (`a.b` stored as `{ a: { b: record } }`). */
function flattenLegacy(node: unknown, prefix: string, out: Map<string, VaultRecord>): void {
  if (isVaultRecord(node)) {
    if (prefix !== '') out.set(prefix, node);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  for (const [k, v] of Object.entries(node)) {
    flattenLegacy(v, prefix === '' ? k : `${prefix}.${k}`, out);
  }
}

const migrated = new WeakSet<VaultStoreShape>();

/** Move legacy nested data into the flat layout without losing any entry. */
function migrateLegacyLayout(store: VaultStoreShape): void {
  if (migrated.has(store)) return;
  const legacyKeys = Object.keys(store.store).filter((k) => k !== ENTRIES_KEY);
  if (legacyKeys.length > 0) {
    const entries = readEntries(store);
    const legacy = new Map<string, VaultRecord>();
    for (const k of legacyKeys) flattenLegacy(store.store[k], k, legacy);
    for (const [name, rec] of legacy) if (!entries.has(name)) entries.set(name, rec);
    // Write the flat copy first; only then drop the legacy keys.
    writeEntries(store, entries);
    for (const k of legacyKeys) store.delete(k);
  }
  migrated.add(store);
}

let storeInstance: VaultStoreShape | null = null;

function getStore(): VaultStoreShape {
  if (!storeInstance) {
    storeInstance = createResilientStore<VaultStoreShape>({
      name: 'restura-vault',
      encryptionKey: getOrCreateEncryptedKey(VAULT_STORE_KEY),
    });
  }
  migrateLegacyLayout(storeInstance);
  return storeInstance;
}

// Vault key shape: 1–256 chars, no control characters. Tight enough to
// prevent silly collisions / log-injection while permitting natural names
// like `STRIPE_SECRET_KEY` and `my-team.api.token`.
const VAULT_KEY_RE = /^[^\x00-\x1F]+$/;
const vaultKey = z.string().min(1).max(256).regex(VAULT_KEY_RE);
export const VaultGetSchema = z.object({ key: vaultKey });
export const VaultSetSchema = z.object({ key: vaultKey, value: z.string().max(64 * 1024) });
export const VaultUnsetSchema = VaultGetSchema;

/** Test-only seam: inject a store (e.g. a real one in a temp dir). */
export function __setVaultStoreForTests(store: VaultStoreShape | null): void {
  storeInstance = store;
}

export type VaultFailure = { ok: false; error: string };

const INVALID_KEY_ERROR = 'Invalid vault key: not a valid key path';

/**
 * Entries are keyed by the raw name inside one record, so no key is ever parsed
 * as a path; the TypeError guard is kept as a defensive failure mapping.
 */
function withKey<T>(op: (store: ReturnType<typeof getStore>) => T): T | VaultFailure {
  // Open the store outside the try so store failures still propagate.
  const store = getStore();
  try {
    return op(store);
  } catch (err) {
    if (err instanceof TypeError) return { ok: false, error: INVALID_KEY_ERROR };
    throw err;
  }
}

export function vaultGet(key: string): { value: string | null } | (VaultFailure & { value: null }) {
  const result = withKey((store) => {
    const rec = readEntries(store).get(key);
    return rec ? { value: rec.value } : { value: null };
  });
  return 'ok' in result ? { ...result, value: null } : result;
}

export function vaultSet(key: string, value: string): { ok: true } | VaultFailure {
  return withKey((store) => {
    const entries = readEntries(store);
    entries.set(key, { value, updatedAt: Date.now() });
    writeEntries(store, entries);
    return { ok: true as const };
  });
}

export function vaultUnset(key: string): { ok: true } | VaultFailure {
  return withKey((store) => {
    const entries = readEntries(store);
    if (entries.delete(key)) writeEntries(store, entries);
    return { ok: true as const };
  });
}

let registered = false;

export function registerVaultHandlers(): void {
  if (registered) return;
  registered = true;

  ipcMain.handle(
    IPC.vault.get,
    createValidatedHandler(IPC.vault.get, VaultGetSchema, async ({ key }) => {
      return vaultGet(key);
    })
  );

  ipcMain.handle(
    IPC.vault.set,
    createValidatedHandler(IPC.vault.set, VaultSetSchema, async ({ key, value }) => {
      return vaultSet(key, value);
    })
  );

  ipcMain.handle(
    IPC.vault.unset,
    createValidatedHandler(IPC.vault.unset, VaultUnsetSchema, async ({ key }) => {
      return vaultUnset(key);
    })
  );

  ipcMain.handle(
    IPC.vault.clear,
    createValidatedHandler(IPC.vault.clear, NoInputSchema, async () => {
      getStore().clear();
      return { ok: true };
    })
  );
}

export function unregisterVaultHandlers(): void {
  if (!registered) return;
  ipcMain.removeHandler(IPC.vault.get);
  ipcMain.removeHandler(IPC.vault.set);
  ipcMain.removeHandler(IPC.vault.unset);
  ipcMain.removeHandler(IPC.vault.clear);
  registered = false;
}
