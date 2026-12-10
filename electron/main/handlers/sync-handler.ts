/**
 * Desktop bucket sync (ADR 0047, phase 4). The renderer binds a collection to
 * an S3-compatible bucket once; the access key, session token and passphrase
 * become main-owned secret handles (`internal:` scope, so a renderer can never
 * splice one into a request) and are resolved only here, when signing. The
 * 3-way merge base per binding lives in userData, never in the renderer.
 * Requests go through a DNS-pinned fetcher.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Fetcher } from '@shared/protocol/types';
import { createLogger } from '@shared/runtime/logger';
import {
  describeIssues,
  S3SyncBindingRecordSchema,
  SyncBaseSchema,
} from '@shared/schemas/sync-persisted';
import { type SyncBase, syncCollection } from '@shared/sync/engine';
import { deriveSyncKeys } from '@shared/sync/engine-crypto';
import type { SyncResolutions } from '@shared/sync/engine-types';
import {
  createS3Client,
  createSigningTransport,
  ensureSyncKdf,
  probeConditionalWrites,
  resolveS3ObjectUrl,
  S3Error,
  type S3Location,
  S3SyncProvider,
  s3ProviderLabel,
} from '@shared/sync/s3';
import type {
  S3SyncBindInput,
  S3SyncBindingInfo,
  S3SyncNetwork,
  S3SyncRunResult,
} from '@shared/sync/s3/ipc-types';
import type { Collection } from '@shared/types';
import { app, ipcMain, type WebContents } from 'electron';
import type { z } from 'zod';
import { IPC } from '../../shared/channels';
import { bindRendererCleanup } from '../ipc/connection-cleanup';
import {
  createKeyedRateLimiter,
  type KeyedRateLimiter,
  rateLimited,
} from '../ipc/ipc-rate-limiter';
import { createValidatedEventHandler, IpcValidationError } from '../ipc/validators/boundary';
import {
  S3SyncBindSchema,
  S3SyncCollectionIdSchema,
  S3SyncCommitSchema,
  S3SyncRunSchema,
} from '../ipc/validators/sync';
import { createClosablePinnedFetch, resolveSafeAddress } from '../security/safe-connect';
import {
  deleteSecretHandle,
  resolveInternalSecretHandle,
  storeInternalSecretHandle,
} from '../security/secret-handle-store';
import {
  assertCollectionSyncAllowed,
  onCollectionSyncGateClosed,
} from '../sync/collection-sync-gate';
import { makeFetchFetcher } from './fetch-fetcher';

const SECRET_SCOPE = 'internal:s3-sync';
/**
 * The user's Security settings (Allow localhost / Allow private IPs) live in
 * the renderer's settings store, which main cannot read; the renderer sends
 * them with each bind / sync, as it does for HTTP requests. Without them the
 * app defaults apply (localhost yes, private ranges no). Cloud metadata
 * addresses stay blocked either way.
 */
const DEFAULT_NETWORK: S3SyncNetwork = { allowLocalhost: true, allowPrivateIPs: false };

interface BindingRecord extends S3SyncBindingInfo {
  secretKeyHandle: string;
  sessionTokenHandle?: string;
  passphraseHandle?: string;
}

interface Deps {
  dataDir: () => string;
  makeFetcher: (
    url: string,
    network: S3SyncNetwork
  ) => Promise<{ fetcher: Fetcher; close: () => Promise<void> }>;
}

let deps: Deps = {
  dataDir: () => path.join(app.getPath('userData'), 's3-sync'),
  // Pinned to the address resolved here (a LAN MinIO such as minio.lan works
  // when the user allows private IPs). The undici Agent is closed after use.
  makeFetcher: async (url, network) => {
    const pinned = await resolveSafeAddress(url, network);
    const closable = createClosablePinnedFetch(pinned.host, pinned.ip);
    return {
      fetcher: makeFetchFetcher({ redirect: 'manual', fetchImpl: closable.fetch }),
      close: closable.close,
    };
  },
};

interface PendingCommit {
  token: string;
  base: SyncBase;
  etag: string;
  revision: number;
  lastSyncedAt: string;
  /** The webContents id that ran the sync; its window closing drops the entry. */
  owner: number;
}
/** Two-phase base: held in memory until the renderer acknowledges the apply. */
const pendingCommits = new Map<string, PendingCommit>();

/** Tests inject a temp directory and a fake fetcher. */
export function __setS3SyncDepsForTests(next: Partial<Deps>): void {
  deps = { ...deps, ...next };
}

const locks = new Map<string, Promise<unknown>>();
function serialised<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(run);
  locks.set(key, next);
  return next;
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, file);
}

const log = createLogger('s3-sync');

/** Parsed JSON, or `undefined` when the file is missing or not JSON. */
async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** Logs a skipped file or entry by its kind and issue codes only, never values. */
function logInvalid(what: string, error: z.ZodError): void {
  log.warn('Skipped invalid bucket sync state', { what, issues: describeIssues(error) });
}

/** The merge base; an invalid file is "no base" (the run is a 2-way merge). */
async function loadBase(collectionId: string): Promise<SyncBase> {
  const raw = await readJson(baseFile(collectionId));
  if (raw === undefined) return {};
  const parsed = SyncBaseSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  logInvalid('base', parsed.error);
  return {};
}

const bindingsFile = () => path.join(deps.dataDir(), 'bindings.json');
const baseFile = (collectionId: string) =>
  path.join(deps.dataDir(), 'base', `${collectionId}.json`);

/**
 * bindings.json as read: `raw` is every entry exactly as stored, `valid` the
 * entries that pass the schema under their own key (the only ones used or
 * listed). Writes go back through `raw`, so an entry this build cannot read
 * (corrupted, hand-edited, from a newer build) keeps its bytes, and a valid
 * entry keeps fields this build does not know (ADR 0014: a schema is a gate,
 * never a transform). `unreadable` marks a file that exists but is not a JSON
 * object; it is backed up before the first write replaces it.
 */
interface BindingsState {
  raw: Record<string, unknown>;
  valid: Record<string, BindingRecord>;
  unreadable: boolean;
}

async function loadBindingsState(): Promise<BindingsState> {
  let text: string;
  try {
    text = await readFile(bindingsFile(), 'utf8');
  } catch (error) {
    // Missing is "no bindings"; any other read failure must not lead to a rewrite.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { raw: {}, valid: {}, unreadable: false };
    }
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    raw = undefined;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    log.warn('Skipped invalid bucket sync state', { what: 'bindings', issues: ['invalid_type'] });
    return { raw: {}, valid: {}, unreadable: true };
  }
  const entries = raw as Record<string, unknown>;
  const valid: Record<string, BindingRecord> = {};
  for (const [collectionId, entry] of Object.entries(entries)) {
    const parsed = S3SyncBindingRecordSchema.safeParse(entry);
    if (!parsed.success) {
      logInvalid('binding', parsed.error);
      continue;
    }
    if (parsed.data.collectionId !== collectionId) {
      log.warn('Skipped invalid bucket sync state', { what: 'binding', issues: ['key_mismatch'] });
      continue;
    }
    valid[collectionId] = parsed.data;
  }
  return { raw: entries, valid, unreadable: false };
}

/** Bindings by collection id; an invalid entry (or a mismatched key) is ignored. */
async function loadBindings(): Promise<Record<string, BindingRecord>> {
  return (await loadBindingsState()).valid;
}

const KNOWN_RECORD_FIELDS: ReadonlySet<string> = new Set(
  Object.keys(S3SyncBindingRecordSchema.shape)
);

/** The fields of a stored record this build's schema does not know. */
function unknownFields(entry: unknown): Record<string, unknown> {
  if (entry === null || typeof entry !== 'object') return {};
  return Object.fromEntries(Object.entries(entry).filter(([key]) => !KNOWN_RECORD_FIELDS.has(key)));
}

/** Writes `raw` back; an unreadable file is first moved aside, never overwritten. */
async function saveBindings(state: BindingsState): Promise<void> {
  if (state.unreadable) {
    const backup = `${bindingsFile()}.unreadable-${Date.now()}`;
    await rename(bindingsFile(), backup);
    log.warn('Backed up unreadable bucket sync state', { what: 'bindings' });
    state.unreadable = false;
  }
  await writeJsonAtomic(bindingsFile(), state.raw);
}

function toInfo(record: BindingRecord): S3SyncBindingInfo {
  const { secretKeyHandle: _s, sessionTokenHandle: _t, passphraseHandle: _p, ...info } = record;
  return info;
}

function locationOf(record: S3SyncBindingInfo): S3Location {
  return {
    endpoint: record.endpoint,
    region: record.region,
    bucket: record.bucket,
    addressing: record.addressing,
  };
}

/** One pinned connection per operation; `close` releases its Agent. */
function pinnedFetcher(network: S3SyncNetwork): { fetcher: Fetcher; close: () => Promise<void> } {
  let pinned: Promise<{ fetcher: Fetcher; close: () => Promise<void> }> | undefined;
  return {
    fetcher: async (req) => {
      // Keep the SSRF guard's reason (it names the host or address, never a
      // credential or signed URL); the signing transport would otherwise
      // replace it with a generic "could not reach".
      pinned ??= deps.makeFetcher(req.url, network).catch((error: unknown) => {
        throw pinningError(error);
      });
      return (await pinned).fetcher(req);
    },
    close: async () => {
      if (pinned) await (await pinned.catch(() => undefined))?.close();
    },
  };
}

function sameLocation(a: S3SyncBindingInfo, b: S3SyncBindingInfo): boolean {
  return (
    a.endpoint === b.endpoint &&
    a.region === b.region &&
    a.bucket === b.bucket &&
    a.prefix === b.prefix &&
    a.addressing === b.addressing &&
    a.encrypt === b.encrypt
  );
}

function handleId(collectionId: string, what: string): string {
  return `s3-sync:${collectionId}:${what}`;
}

export async function s3SyncBind(
  input: S3SyncBindInput & { network?: S3SyncNetwork }
): Promise<S3SyncBindingInfo> {
  const network = input.network ?? DEFAULT_NETWORK;
  const location: S3Location = {
    endpoint: input.endpoint,
    region: input.region,
    bucket: input.bucket,
    addressing: input.addressing,
  };
  // Fail fast on a bad bucket name / endpoint (SSRF guard included).
  resolveS3ObjectUrl(location, '', network);
  const probeConnection = pinnedFetcher(network);
  // Refuse a provider that ignores conditional writes before anything is stored.
  const probeClient = createS3Client({
    transport: createSigningTransport({
      location,
      credentials: {
        accessKeyId: input.accessKeyId,
        secretAccessKey: input.secretAccessKey,
        ...(input.sessionToken ? { sessionToken: input.sessionToken } : {}),
      },
      fetcher: probeConnection.fetcher,
      validation: network,
    }),
  });
  try {
    await probeConditionalWrites(probeClient, input.prefix, s3ProviderLabel(input.endpoint));
  } finally {
    await probeConnection.close();
  }
  return serialised('bindings', async () => {
    const state = await loadBindingsState();
    const bindings = state.valid;
    const store = (what: string, value: string) => {
      const id = handleId(input.collectionId, what);
      storeInternalSecretHandle({ id, value, scope: SECRET_SCOPE, label: `Bucket sync ${what}` });
      return id;
    };
    const record: BindingRecord = {
      collectionId: input.collectionId,
      ...location,
      prefix: input.prefix,
      accessKeyId: input.accessKeyId,
      encrypt: input.encrypt,
      secretKeyHandle: store('secret-key', input.secretAccessKey),
      ...(input.sessionToken
        ? { sessionTokenHandle: store('session-token', input.sessionToken) }
        : {}),
      ...(input.encrypt && input.passphrase
        ? { passphraseHandle: store('passphrase', input.passphrase) }
        : {}),
    };
    if (!input.sessionToken) deleteSecretHandle(handleId(input.collectionId, 'session-token'));
    if (!record.passphraseHandle) deleteSecretHandle(handleId(input.collectionId, 'passphrase'));
    // Re-binding the same location (new keys, unlock) keeps the rollback state
    // and the merge base; a new location starts from scratch.
    const previous = bindings[input.collectionId];
    const keep = previous && sameLocation(previous, record);
    if (keep) {
      if (previous.lastSyncedAt) record.lastSyncedAt = previous.lastSyncedAt;
      if (previous.lastSyncedEtag) record.lastSyncedEtag = previous.lastSyncedEtag;
      if (previous.lastRevision !== undefined) record.lastRevision = previous.lastRevision;
    }
    // Same location: fields a newer build added to the stored record stay.
    state.raw[input.collectionId] = keep
      ? { ...unknownFields(state.raw[input.collectionId]), ...record }
      : record;
    await saveBindings(state);
    if (!keep) await rm(baseFile(input.collectionId), { force: true });
    pendingCommits.delete(input.collectionId);
    return toInfo(record);
  });
}

export async function s3SyncList(): Promise<S3SyncBindingInfo[]> {
  return Object.values(await loadBindings()).map(toInfo);
}

export async function s3SyncUnbind(collectionId: string): Promise<true> {
  return serialised('bindings', async () => {
    const state = await loadBindingsState();
    delete state.raw[collectionId];
    await saveBindings(state);
    for (const what of ['secret-key', 'session-token', 'passphrase']) {
      deleteSecretHandle(handleId(collectionId, what));
    }
    await rm(baseFile(collectionId), { force: true });
    pendingCommits.delete(collectionId);
    return true as const;
  });
}

/**
 * Running and queued syncs, keyed by the window (webContents id) that started
 * them and the collection: a window can cancel only its own runs.
 */
const inFlight = new Map<string, Set<AbortController>>();
const runKey = (owner: number, collectionId: string) => `${owner}:${collectionId}`;

/** Aborts this window's running and queued syncs of the collection; false when none. */
export function s3SyncCancel(collectionId: string, owner = 0): boolean {
  const key = runKey(owner, collectionId);
  const controllers = inFlight.get(key);
  if (!controllers || controllers.size === 0) return false;
  for (const controller of controllers) controller.abort(new Error('Sync cancelled.'));
  inFlight.delete(key);
  return true;
}

/** Aborts every running and queued sync of every window (the sync gate closed). */
export function s3SyncCancelAll(): void {
  for (const controllers of inFlight.values()) {
    for (const controller of controllers) controller.abort(new Error('Sync cancelled.'));
  }
  inFlight.clear();
}
onCollectionSyncGateClosed(s3SyncCancelAll);

/**
 * The window that started runs went away (closed, reloaded, crashed): abort
 * its running and queued syncs and forget the results it never acknowledged,
 * so nothing outlives the renderer that would apply them.
 */
export function s3SyncDisposeOwner(owner: number): void {
  const prefix = `${owner}:`;
  for (const [key, controllers] of inFlight) {
    if (!key.startsWith(prefix)) continue;
    for (const controller of controllers) controller.abort(new Error('Sync cancelled.'));
    inFlight.delete(key);
  }
  for (const [collectionId, pending] of pendingCommits) {
    if (pending.owner === owner) pendingCommits.delete(collectionId);
  }
}

export async function s3SyncRun(input: {
  collectionId: string;
  collection: Collection;
  resolutions?: SyncResolutions;
  adoptRemote?: boolean;
  network?: S3SyncNetwork;
  /** The webContents id that asked; only it may cancel this run. */
  owner?: number;
}): Promise<S3SyncRunResult> {
  const network = input.network ?? DEFAULT_NETWORK;
  // Registered before queueing, so a run still waiting behind another can be cancelled.
  const key = runKey(input.owner ?? 0, input.collectionId);
  const controller = new AbortController();
  const controllers = inFlight.get(key) ?? new Set<AbortController>();
  controllers.add(controller);
  inFlight.set(key, controllers);
  const release = () => {
    const current = inFlight.get(key);
    current?.delete(controller);
    if (current?.size === 0) inFlight.delete(key);
  };
  return serialised(`run:${input.collectionId}`, async () => {
    if (controller.signal.aborted) throw new Error('Sync cancelled.');
    const connection = pinnedFetcher(network);
    try {
      return await runWith(connection.fetcher, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Sync cancelled.');
      throw error;
    } finally {
      await connection.close();
    }
  }).finally(release);

  async function runWith(fetcher: Fetcher, signal: AbortSignal): Promise<S3SyncRunResult> {
    const record = (await loadBindings())[input.collectionId];
    if (!record) throw new Error('This collection is not bound to a bucket.');
    const secretAccessKey = resolveInternalSecretHandle(record.secretKeyHandle, SECRET_SCOPE);
    if (!secretAccessKey) throw new Error('The bucket secret key is missing; bind again.');
    const sessionToken = record.sessionTokenHandle
      ? resolveInternalSecretHandle(record.sessionTokenHandle, SECRET_SCOPE)
      : undefined;
    const client = createS3Client({
      transport: createSigningTransport({
        location: locationOf(record),
        credentials: {
          accessKeyId: record.accessKeyId,
          secretAccessKey,
          ...(sessionToken ? { sessionToken } : {}),
        },
        fetcher,
        validation: network,
      }),
    });
    let encryption: Awaited<ReturnType<typeof deriveSyncKeys>> | undefined;
    if (record.encrypt) {
      const passphrase = record.passphraseHandle
        ? resolveInternalSecretHandle(record.passphraseHandle, SECRET_SCOPE)
        : undefined;
      if (!passphrase) throw new Error('The sync passphrase is missing; bind again.');
      encryption = await deriveSyncKeys(
        passphrase,
        await ensureSyncKdf(client, record.prefix, signal)
      );
    }
    const base = await loadBase(input.collectionId);
    const resolutions = input.resolutions;
    const result = await syncCollection({
      provider: new S3SyncProvider({
        client,
        prefix: record.prefix,
        collectionId: input.collectionId,
      }),
      binding: {
        collectionId: input.collectionId,
        channel: 's3',
        location: `s3://${record.bucket}/${record.prefix}`,
        encrypt: record.encrypt,
        ...(record.lastSyncedEtag ? { lastSyncedEtag: record.lastSyncedEtag } : {}),
      },
      collection: input.collection,
      base,
      ...(record.lastRevision !== undefined ? { lastRevision: record.lastRevision } : {}),
      ...(encryption ? { encryption } : {}),
      ...(resolutions ? { resolutions } : {}),
      ...(input.adoptRemote ? { adoptRemote: true } : {}),
      signal,
    });
    if (result.status === 'conflicts') {
      return { status: 'conflicts', conflicts: result.conflicts };
    }
    const lastSyncedAt = new Date().toISOString();
    const commitToken = randomBytes(16).toString('hex');
    pendingCommits.set(input.collectionId, {
      token: commitToken,
      base: result.newBase,
      etag: result.etag,
      revision: result.revision,
      lastSyncedAt,
      owner: input.owner ?? 0,
    });
    return {
      status: 'synced',
      revision: result.revision,
      lastSyncedAt,
      redactedCount: result.redactedCount,
      ...(result.pulledCollection ? { pulledCollection: result.pulledCollection } : {}),
      commitToken,
    };
  }
}

/**
 * Second phase: the renderer applied the pulled collection, so the merge base
 * and the binding's rollback state may advance. An unknown or superseded
 * token is refused; the next sync then merges against the previous base.
 */
export async function s3SyncCommit(input: {
  collectionId: string;
  commitToken: string;
}): Promise<true> {
  return serialised(`run:${input.collectionId}`, async () => {
    const pending = pendingCommits.get(input.collectionId);
    if (!pending || pending.token !== input.commitToken) {
      throw new Error('This sync result is out of date; sync again.');
    }
    pendingCommits.delete(input.collectionId);
    await serialised('bindings', async () => {
      const state = await loadBindingsState();
      // Unbound meanwhile: no-op, and never recreate base/<id>.json.
      if (!state.valid[input.collectionId]) return;
      await writeJsonAtomic(baseFile(input.collectionId), pending.base);
      // The stored record, unknown fields included, with the rollback state advanced.
      state.raw[input.collectionId] = {
        ...(state.raw[input.collectionId] as Record<string, unknown>),
        lastSyncedAt: pending.lastSyncedAt,
        lastSyncedEtag: pending.etag,
        lastRevision: pending.revision,
      };
      await saveBindings(state);
    });
    return true as const;
  });
}

/**
 * Per-window budgets, made fresh at each registration. `list` is read-only and
 * runs on export, delete and disconnected-binding cleanup bursts, so it has
 * its own, larger budget and never spends the one bind / sync / commit share.
 */
const S3_SYNC_RATE = { max: 120, windowMs: 60_000 };
const S3_SYNC_LIST_RATE = { max: 600, windowMs: 60_000 };

/**
 * Main's collection sync gate (ADR 0047): bind, sync and commit need the
 * opt-in and the kill switch. List, cancel and unbind stay allowed, so a user
 * who turned sync off can still see and remove a binding and its credentials.
 */
const GATED_CHANNELS: ReadonlySet<string> = new Set([
  IPC.s3Sync.bind,
  IPC.s3Sync.sync,
  IPC.s3Sync.commit,
]);

type Envelope = { ok: true; result: unknown } | { ok: false; error: string };

/**
 * One bucket sync channel: rate limit, then the repo's validated handler
 * (trusted sender + Zod), then the gate. Every outcome is an `{ok, error}`
 * envelope except an untrusted frame (or a rate-limit refusal), which is
 * refused outright.
 */
function command<S extends z.ZodType>(
  limiter: KeyedRateLimiter,
  channel: string,
  schema: S,
  run: (data: z.infer<S>, event: Electron.IpcMainInvokeEvent) => Promise<unknown>
) {
  const validated = createValidatedEventHandler(
    channel,
    schema as z.ZodType<z.infer<S>>,
    async (data: z.infer<S>, event): Promise<Envelope> => {
      try {
        if (GATED_CHANNELS.has(channel)) assertCollectionSyncAllowed('optIn');
        return { ok: true, result: await run(data, event) };
      } catch (error) {
        // Messages from the shared client never carry credentials or signed URLs.
        return { ok: false, error: error instanceof Error ? error.message : 'Bucket sync failed.' };
      }
    }
  );
  ipcMain.handle(
    channel,
    rateLimited(limiter, async (event: Electron.IpcMainInvokeEvent, payload: unknown) => {
      try {
        return await validated(event, payload);
      } catch (error) {
        // Only a schema rejection becomes the envelope (its issues are logged
        // without values); an untrusted frame and anything else propagate.
        if (!(error instanceof IpcValidationError)) throw error;
        const refused: Envelope = { ok: false, error: 'Invalid bucket sync request.' };
        return refused;
      }
    })
  );
}

export function registerS3SyncIPC(): void {
  const limiter = createKeyedRateLimiter(S3_SYNC_RATE.max, S3_SYNC_RATE.windowMs);
  const listLimiter = createKeyedRateLimiter(S3_SYNC_LIST_RATE.max, S3_SYNC_LIST_RATE.windowMs);
  command(limiter, IPC.s3Sync.bind, S3SyncBindSchema, (data) =>
    s3SyncBind(data as S3SyncBindInput & { network?: S3SyncNetwork })
  );
  command(listLimiter, IPC.s3Sync.list, S3SyncCollectionIdSchema.partial(), () => s3SyncList());
  command(limiter, IPC.s3Sync.sync, S3SyncRunSchema, (data, event) => {
    bindRendererCleanup(inFlight, event.sender as WebContents, s3SyncDisposeOwner);
    return s3SyncRun({
      owner: event.sender.id,
      collectionId: data.collectionId,
      collection: data.collection as unknown as Collection,
      ...(data.resolutions ? { resolutions: data.resolutions } : {}),
      ...(data.adoptRemote ? { adoptRemote: true } : {}),
      ...(data.network ? { network: data.network } : {}),
    });
  });
  command(limiter, IPC.s3Sync.commit, S3SyncCommitSchema, (data) => s3SyncCommit(data));
  command(limiter, IPC.s3Sync.unbind, S3SyncCollectionIdSchema, ({ collectionId }) =>
    s3SyncUnbind(collectionId)
  );
  command(limiter, IPC.s3Sync.cancel, S3SyncCollectionIdSchema, async ({ collectionId }, event) =>
    s3SyncCancel(collectionId, event.sender.id)
  );
}

export function unregisterS3SyncIPC(): void {
  for (const channel of Object.values(IPC.s3Sync)) ipcMain.removeHandler(channel);
}

/**
 * DNS pinning fails two ways. A guard rejection (metadata, private or blocked
 * address) is a plain Error with no `code`: that is "not allowed". A DNS or
 * socket failure carries a Node error code (ENOTFOUND, EAI_AGAIN, ECONNREFUSED…),
 * or resolves to no records: that is an unreachable endpoint, not a policy
 * decision. Only the code is reported for those, never the host or URL.
 */
function pinningError(error: unknown): S3Error {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^E[A-Z_]+$/.test(code)) {
    return new S3Error('http', `Could not reach the bucket endpoint (${code}).`);
  }
  const message = error instanceof Error ? error.message : '';
  if (/^DNS resolution returned no records/.test(message)) {
    return new S3Error('http', 'Could not reach the bucket endpoint (no DNS records).');
  }
  return new S3Error('invalid-config', `The endpoint is not allowed: ${message || 'blocked'}.`);
}
