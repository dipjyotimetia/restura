/**
 * Main-process secret handle store.
 *
 * Purpose: when an auth descriptor carries a `SecretRef` with `kind: 'handle'`,
 * the renderer never sees the plaintext value. Instead, the handle id points
 * at this store, which is backed by electron-store + safeStorage (the same
 * encryption setup as the credential store — see store-handler.ts for the
 * key-management rationale).
 *
 * Lifecycle:
 *  1. The renderer asks main to store a new secret via the `secret:store` IPC.
 *     Main generates a UUID, writes the encrypted value, and returns the handle.
 *  2. The renderer persists only the handle in its Zustand store. No plaintext
 *     ever appears in Dexie / electron-store at this scope.
 *  3. When a request needs to be signed, a handler in main calls
 *     `resolveSecretHandle()` to read the plaintext, signs the wire bytes,
 *     and lets the plaintext go out of scope.
 *  4. The renderer can ask main to delete a handle via `secret:delete`
 *     (never a main-owned `internal:` record: see INTERNAL_SECRET_SCOPE_PREFIX).
 *
 * Security properties:
 *  - `secret:resolve` is intentionally NOT exposed via the preload IPC bridge.
 *    Only main-process modules can resolve handles. Adding it to the preload
 *    bridge would defeat the entire purpose of the pattern.
 *  - Handle ids are version-4 UUIDs, so guessing one is computationally
 *    infeasible — EXCEPT broker (Kafka / MQTT) credential handles, which are
 *    UUIDv5s of `<protocol>:<connectionId>:<field>`
 *    (`shared/protocol/broker-secret-id.ts`). Their predictability is safe
 *    only because main binds each to its own connection + field at resolve
 *    time (a broker handle is never resolved for another connection or
 *    feature) and connection / preset ids are renderer-local, never imported
 *    from shared collections. Ids are not secrets but shouldn't be logged
 *    either (the request-logger redacts them).
 *  - The encryption key lives in OS keychain via safeStorage; if the key
 *    cannot be retrieved, the store falls back to a 0o600 plaintext key file
 *    with a loud warning (matching the credential store's policy).
 */

import * as crypto from 'node:crypto';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { MAX_SECRETS_PER_CALL } from '../../shared/secret-batch';
import { createKeyedRateLimiter, rateLimited } from '../ipc/ipc-rate-limiter';
import { assertTrustedSender } from '../ipc/ipc-validators';
import { createResilientStore } from '../storage/resilient-store';
import { getOrCreateEncryptedKey } from './encrypted-key';
import { hasControlChars } from './mcp-stdio-policy';
import { SECRET_HANDLE_STORE_KEY } from './store-keys';

interface HandleRecord {
  value: string;
  label?: string;
  createdAt: number;
  /** Optional namespace — lets the MCP server filter resolvable handles by tool/collection. */
  scope?: string;
}

export interface SecretStoreShape {
  get: (key: string) => HandleRecord | undefined;
  set: (key: string, value: HandleRecord) => void;
  delete: (key: string) => void;
  clear: () => void;
  has: (key: string) => boolean;
  store: Record<string, HandleRecord>;
}

let storeInstance: SecretStoreShape | null = null;

/**
 * Test-only seam: vitest's `vi.mock` cannot intercept the lazy CJS
 * `require('electron-store')` in getStore(), so unit tests inject an
 * in-memory store here instead. Never called in production code.
 */
export function __setSecretStoreForTests(store: SecretStoreShape | null): void {
  storeInstance = store;
}

function getStore(): SecretStoreShape {
  if (storeInstance) return storeInstance;
  storeInstance = createResilientStore<SecretStoreShape>({
    name: 'restura-secret-handles',
    encryptionKey: getOrCreateEncryptedKey(SECRET_HANDLE_STORE_KEY),
  });
  return storeInstance;
}

// ---------------------------------------------------------------------------
// Public API (main-process only)
// ---------------------------------------------------------------------------

/**
 * Create or update a secret handle. If `id` is omitted, a new UUID is generated.
 * Returns the handle id — the renderer should round-trip this through its
 * auth descriptor (`{ kind: 'handle', id }`) but never the plaintext.
 */
export function storeSecretHandle(args: {
  id?: string;
  value: string;
  label?: string;
  scope?: string;
}): { id: string } {
  const id = args.id ?? crypto.randomUUID();
  const record: HandleRecord = {
    value: args.value,
    createdAt: Date.now(),
    ...(args.label !== undefined ? { label: args.label } : {}),
    ...(args.scope !== undefined ? { scope: args.scope } : {}),
  };
  getStore().set(id, record);
  return { id };
}

/**
 * Store new handles with one write of the file: it is rewritten whole each
 * time, so an import's secrets one by one would rewrite it thousands of times.
 */
export function storeSecretHandles(secrets: ReadonlyArray<{ value: string; label?: string }>) {
  const createdAt = Date.now();
  const added = secrets.map(
    ({ value, label }) =>
      [
        crypto.randomUUID(),
        { value, createdAt, ...(label !== undefined ? { label } : {}) },
      ] as const
  );
  const store = getStore();
  store.store = { ...store.store, ...Object.fromEntries(added) };
  return added.map(([id]) => id);
}

/**
 * Scope prefix for main-owned records (e.g. MCP OAuth tokens, #856). Such a
 * record is written and read only by main-process code through the
 * `*InternalSecretHandle` helpers: {@link resolveSecretHandle} (the path every
 * renderer-supplied `{ kind: 'handle', id }` takes) refuses it, so a renderer
 * can't splice an internal handle id into, say, a bearer field aimed at an
 * attacker's host; `secret:store` / `secret:copy` refuse to overwrite it and
 * `secret:delete` refuses to remove it. The renderer may list one (metadata
 * only); removing it is the owning feature's job (MCP `mcp:oauth:signOut`,
 * turning bucket sync off), which deletes it from main.
 */
export const INTERNAL_SECRET_SCOPE_PREFIX = 'internal:';

const INTERNAL_RECORD_ERROR = 'This secret is managed by Restura and cannot be overwritten';
const INTERNAL_RECORD_DELETE_ERROR =
  'This secret is managed by Restura: sign out of the MCP server or turn off bucket sync to remove it';

function isInternalRecord(record: HandleRecord | undefined): boolean {
  return record?.scope?.startsWith(INTERNAL_SECRET_SCOPE_PREFIX) === true;
}

/**
 * Resolve a handle to its plaintext value. Main-process only — DO NOT
 * surface this via the preload bridge. Internal (main-owned) records never
 * resolve here — see {@link INTERNAL_SECRET_SCOPE_PREFIX}.
 */
export function resolveSecretHandle(id: string): string | undefined {
  const record = getStore().get(id);
  if (isInternalRecord(record)) return undefined;
  return record?.value;
}

/** Write a main-owned record under an `internal:` scope. */
export function storeInternalSecretHandle(args: {
  id: string;
  value: string;
  scope: string;
  label?: string;
}): void {
  if (!args.scope.startsWith(INTERNAL_SECRET_SCOPE_PREFIX)) {
    throw new Error('internal secret handles need an internal: scope');
  }
  storeSecretHandle(args);
}

/** Read a main-owned record; only resolves when the record carries exactly `scope`. */
export function resolveInternalSecretHandle(id: string, scope: string): string | undefined {
  const record = getStore().get(id);
  return record && record.scope === scope ? record.value : undefined;
}

/** Delete a handle. Idempotent — silent if the id is unknown. */
export function deleteSecretHandle(id: string): void {
  getStore().delete(id);
}

/** Read-only metadata about a handle. Plaintext is never returned. */
export function describeSecretHandle(
  id: string
): { label?: string; scope?: string; createdAt: number } | undefined {
  const record = getStore().get(id);
  if (!record) return undefined;
  return {
    ...(record.label !== undefined ? { label: record.label } : {}),
    ...(record.scope !== undefined ? { scope: record.scope } : {}),
    createdAt: record.createdAt,
  };
}

/** List all known handles (metadata only). Used by the Settings UI. */
export function listSecretHandles(): Array<{
  id: string;
  label?: string;
  scope?: string;
  createdAt: number;
}> {
  const all = getStore().store;
  return Object.entries(all).map(([id, record]) => ({
    id,
    ...(record.label !== undefined ? { label: record.label } : {}),
    ...(record.scope !== undefined ? { scope: record.scope } : {}),
    createdAt: record.createdAt,
  }));
}

// ---------------------------------------------------------------------------
// IPC registration — renderer-callable channels
// ---------------------------------------------------------------------------

const StoreInputSchema = z.object({
  value: z
    .string()
    .min(1)
    .max(64 * 1024),
  // Labels are shown in native consent dialogs: no control/format/separator chars.
  label: z
    .string()
    .max(256)
    .refine((v) => !hasControlChars(v), {
      message: 'Label must not contain control, format or line-separator characters',
    })
    .optional(),
  scope: z.string().max(128).optional(),
  // Optional id allows the renderer to update an existing handle in place.
  id: z.uuid().optional(),
});

const StoreManyItemSchema = StoreInputSchema.pick({ value: true, label: true }).strict();
// Items are checked one by one, so a single oversized secret does not refuse the rest.
const StoreManySchema = z.array(z.unknown()).min(1).max(MAX_SECRETS_PER_CALL);

const HandleIdSchema = z.object({
  id: z.uuid(),
});

const CopyInputSchema = z.object({
  from: z.uuid(),
  to: z.uuid(),
  label: StoreInputSchema.shape.label,
});

// Bounds a runaway renderer. Importing a collection stores its secrets through
// `secret:store-many`, so even a very large one takes a handful of calls.
export const secretRateLimiter = createKeyedRateLimiter(600, 60_000);

/**
 * Register one secret channel with the shared IPC policy stack: keyed rate
 * limit → trusted-sender check → Zod validation. Unlike
 * `createValidatedHandler` (which rejects the invoke on invalid input), this
 * surface's renderer contract returns `{ ok: false, error }` for validation
 * failures — the preload bridge types and call sites in SecretInput /
 * SettingsDrawer / secretRef-migrations branch on `result.ok` rather than
 * catching rejections, so that shape is preserved here.
 */
function handleSecretChannel<TInput>(
  channel: string,
  schema: z.ZodType<TInput>,
  impl: (input: TInput) => Record<string, unknown>
): void {
  ipcMain.handle(
    channel,
    rateLimited(secretRateLimiter, (event, payload: unknown) => {
      assertTrustedSender(channel, event);
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        return { ok: false, error: z.prettifyError(parsed.error) };
      }
      return impl(parsed.data);
    })
  );
}

/**
 * Register IPC handlers. NOTE: `secret:resolve` is deliberately absent here —
 * resolution is a main-process-only operation. The renderer can never read
 * plaintext back out of the store.
 *
 * The describe surface is split across two channels (one + many) rather than
 * a single channel whose return shape varies by input — the latter discriminates
 * by key presence (`handle` vs `handles`), which is awkward to type-narrow on
 * the renderer side.
 */
export function registerSecretHandleIPC(): void {
  handleSecretChannel(IPC.secret.store, StoreInputSchema, (args) => {
    // Main-owned records (MCP OAuth tokens, …) are not renderer-writable.
    if (
      args.scope?.startsWith(INTERNAL_SECRET_SCOPE_PREFIX) ||
      (args.id !== undefined && isInternalRecord(getStore().get(args.id)))
    ) {
      return { ok: false, error: INTERNAL_RECORD_ERROR };
    }
    const { id } = storeSecretHandle({
      value: args.value,
      ...(args.label !== undefined ? { label: args.label } : {}),
      ...(args.scope !== undefined ? { scope: args.scope } : {}),
      ...(args.id !== undefined ? { id: args.id } : {}),
    });
    return { ok: true, id };
  });

  handleSecretChannel(IPC.secret.storeMany, StoreManySchema, (items) => {
    const parsed = items.map((item) => StoreManyItemSchema.safeParse(item));
    const stored = storeSecretHandles(
      parsed.flatMap((result) =>
        result.success
          ? [
              {
                value: result.data.value,
                ...(result.data.label !== undefined ? { label: result.data.label } : {}),
              },
            ]
          : []
      )
    );
    return { ok: true, ids: parsed.map((result) => (result.success ? stored.shift() : null)) };
  });

  handleSecretChannel(IPC.secret.delete, HandleIdSchema, ({ id }) => {
    // Main-owned records (S3 credentials, MCP OAuth tokens) are protected like
    // store/copy protect them: only the feature that owns one removes it.
    if (isInternalRecord(getStore().get(id))) {
      return { ok: false, error: INTERNAL_RECORD_DELETE_ERROR };
    }
    deleteSecretHandle(id);
    return { ok: true };
  });

  handleSecretChannel(IPC.secret.describe, HandleIdSchema, ({ id }) => {
    const desc = describeSecretHandle(id);
    return { ok: true, handle: desc ?? null };
  });

  // `list` takes no payload — the renderer invokes with zero args, which
  // arrives here as `undefined`.
  handleSecretChannel(IPC.secret.list, z.undefined(), () => {
    return { ok: true, handles: listSecretHandles() };
  });

  handleSecretChannel(IPC.secret.clear, z.undefined(), () => {
    getStore().clear();
    return { ok: true };
  });

  // Main-side duplicate: lets the renderer move a stored secret between scopes
  // (connection ↔ saved preset) without the plaintext ever crossing IPC.
  handleSecretChannel(IPC.secret.copy, CopyInputSchema, ({ from, to, label }) => {
    const source = getStore().get(from);
    if (isInternalRecord(getStore().get(to))) {
      return { ok: false, error: INTERNAL_RECORD_ERROR };
    }
    if (!source || isInternalRecord(source)) return { ok: true, copied: false };
    storeSecretHandle({
      id: to,
      value: source.value,
      ...(label !== undefined
        ? { label }
        : source.label !== undefined
          ? { label: source.label }
          : {}),
      ...(source.scope !== undefined ? { scope: source.scope } : {}),
    });
    return { ok: true, copied: true };
  });
}

/** Tear down IPC handlers; idempotent. */
export function unregisterSecretHandleIPC(): void {
  ipcMain.removeHandler(IPC.secret.store);
  ipcMain.removeHandler(IPC.secret.storeMany);
  ipcMain.removeHandler(IPC.secret.delete);
  ipcMain.removeHandler(IPC.secret.describe);
  ipcMain.removeHandler(IPC.secret.list);
  ipcMain.removeHandler(IPC.secret.clear);
  ipcMain.removeHandler(IPC.secret.copy);
}

// ---------------------------------------------------------------------------
// Helper for IPC handlers in other modules
// ---------------------------------------------------------------------------

/**
 * Resolve a `SecretRef`-shaped value to plaintext. Accepts:
 *  - a plain string (returned as-is, for compatibility with legacy auth descriptors)
 *  - `{ kind: 'inline', value }` (returns .value)
 *  - `{ kind: 'handle', id }` (resolves through the store)
 *
 * Returns undefined if the handle is unknown — callers should treat that
 * as "secret missing" and fail the request explicitly rather than sending
 * an empty string.
 */
export function unwrapSecretValueMain(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    const v = value as { kind?: unknown; value?: unknown; id?: unknown };
    if (v.kind === 'inline' && typeof v.value === 'string') return v.value;
    if (v.kind === 'handle' && typeof v.id === 'string') {
      return resolveSecretHandle(v.id);
    }
  }
  return undefined;
}
