/**
 * Desktop bucket sync (ADR 0047, phase 4). The renderer binds a collection to
 * an S3-compatible bucket once; the access key, session token and passphrase
 * become main-owned secret handles (`internal:` scope, so a renderer can never
 * splice one into a request) and are resolved only here, when signing. The
 * 3-way merge base per binding lives in userData, never in the renderer.
 * Requests go through a DNS-pinned fetcher (`makePinnedFetcher`).
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Fetcher } from '@shared/protocol/types';
import { type SyncBase, syncCollection } from '@shared/sync/engine';
import { deriveSyncKeys } from '@shared/sync/engine-crypto';
import {
  createS3Client,
  createSigningTransport,
  ensureSyncKdf,
  resolveS3ObjectUrl,
  type S3Location,
  S3SyncProvider,
} from '@shared/sync/s3';
import type {
  S3SyncBindInput,
  S3SyncBindingInfo,
  S3SyncRunResult,
} from '@shared/sync/s3/ipc-types';
import type { Collection } from '@shared/types';
import { app, ipcMain } from 'electron';
import type { z } from 'zod';
import { IPC } from '../../shared/channels';
import { createKeyedRateLimiter, rateLimited } from '../ipc/ipc-rate-limiter';
import { assertTrustedSender } from '../ipc/validators/boundary';
import {
  S3SyncBindSchema,
  S3SyncCollectionIdSchema,
  S3SyncRunSchema,
} from '../ipc/validators/sync';
import {
  deleteSecretHandle,
  resolveInternalSecretHandle,
  storeInternalSecretHandle,
} from '../security/secret-handle-store';
import { makePinnedFetcher } from './fetch-fetcher';

const SECRET_SCOPE = 'internal:s3-sync';
/** Desktop talks to the user's own network (local MinIO etc.); metadata stays blocked. */
const DESKTOP_VALIDATION = { allowLocalhost: true, allowPrivateIPs: true };

interface BindingRecord extends S3SyncBindingInfo {
  secretKeyHandle: string;
  sessionTokenHandle?: string;
  passphraseHandle?: string;
}

interface Deps {
  dataDir: () => string;
  makeFetcher: (url: string) => Promise<Fetcher>;
}

let deps: Deps = {
  dataDir: () => path.join(app.getPath('userData'), 's3-sync'),
  makeFetcher: (url) => makePinnedFetcher(url, { allowLocalhost: true }),
};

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

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

const bindingsFile = () => path.join(deps.dataDir(), 'bindings.json');
const baseFile = (collectionId: string) =>
  path.join(deps.dataDir(), 'base', `${collectionId}.json`);

async function loadBindings(): Promise<Record<string, BindingRecord>> {
  return readJson<Record<string, BindingRecord>>(bindingsFile(), {});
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

function handleId(collectionId: string, what: string): string {
  return `s3-sync:${collectionId}:${what}`;
}

export async function s3SyncBind(input: S3SyncBindInput): Promise<S3SyncBindingInfo> {
  const location: S3Location = {
    endpoint: input.endpoint,
    region: input.region,
    bucket: input.bucket,
    addressing: input.addressing,
  };
  // Fail fast on a bad bucket name / endpoint (SSRF guard included).
  resolveS3ObjectUrl(location, '', DESKTOP_VALIDATION);
  return serialised('bindings', async () => {
    const bindings = await loadBindings();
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
    bindings[input.collectionId] = record;
    await writeJsonAtomic(bindingsFile(), bindings);
    // A new location starts from an empty merge base.
    await rm(baseFile(input.collectionId), { force: true });
    return toInfo(record);
  });
}

export async function s3SyncList(): Promise<S3SyncBindingInfo[]> {
  return Object.values(await loadBindings()).map(toInfo);
}

export async function s3SyncUnbind(collectionId: string): Promise<true> {
  return serialised('bindings', async () => {
    const bindings = await loadBindings();
    delete bindings[collectionId];
    await writeJsonAtomic(bindingsFile(), bindings);
    for (const what of ['secret-key', 'session-token', 'passphrase']) {
      deleteSecretHandle(handleId(collectionId, what));
    }
    await rm(baseFile(collectionId), { force: true });
    return true as const;
  });
}

export async function s3SyncRun(input: {
  collectionId: string;
  collection: Collection;
  resolutions?: Record<string, string | null>;
}): Promise<S3SyncRunResult> {
  return serialised(`run:${input.collectionId}`, async () => {
    const record = (await loadBindings())[input.collectionId];
    if (!record) throw new Error('This collection is not bound to a bucket.');
    const secretAccessKey = resolveInternalSecretHandle(record.secretKeyHandle, SECRET_SCOPE);
    if (!secretAccessKey) throw new Error('The bucket secret key is missing; bind again.');
    const sessionToken = record.sessionTokenHandle
      ? resolveInternalSecretHandle(record.sessionTokenHandle, SECRET_SCOPE)
      : undefined;
    let pinned: Fetcher | undefined;
    const fetcher: Fetcher = async (req) => {
      pinned ??= await deps.makeFetcher(req.url);
      return pinned(req);
    };
    const client = createS3Client({
      transport: createSigningTransport({
        location: locationOf(record),
        credentials: {
          accessKeyId: record.accessKeyId,
          secretAccessKey,
          ...(sessionToken ? { sessionToken } : {}),
        },
        fetcher,
        validation: DESKTOP_VALIDATION,
      }),
    });
    let encryption: Awaited<ReturnType<typeof deriveSyncKeys>> | undefined;
    if (record.encrypt) {
      const passphrase = record.passphraseHandle
        ? resolveInternalSecretHandle(record.passphraseHandle, SECRET_SCOPE)
        : undefined;
      if (!passphrase) throw new Error('The sync passphrase is missing; bind again.');
      encryption = await deriveSyncKeys(passphrase, await ensureSyncKdf(client, record.prefix));
    }
    const base = await readJson<SyncBase>(baseFile(input.collectionId), {});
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
      ...(resolutions ? { decide: async () => resolutions } : {}),
    });
    if (result.status === 'conflicts') {
      return { status: 'conflicts', conflicts: result.conflicts };
    }
    const lastSyncedAt = new Date().toISOString();
    await writeJsonAtomic(baseFile(input.collectionId), result.newBase);
    await serialised('bindings', async () => {
      const bindings = await loadBindings();
      const current = bindings[input.collectionId];
      if (!current) return;
      bindings[input.collectionId] = {
        ...current,
        lastSyncedAt,
        lastSyncedEtag: result.etag,
        lastRevision: result.revision,
      };
      await writeJsonAtomic(bindingsFile(), bindings);
    });
    return {
      status: 'synced',
      revision: result.revision,
      lastSyncedAt,
      redactedCount: result.redactedCount,
      ...(result.pulledCollection ? { pulledCollection: result.pulledCollection } : {}),
    };
  });
}

const s3SyncRateLimiter = createKeyedRateLimiter(120, 60_000);

function command<S extends z.ZodType>(
  channel: string,
  schema: S,
  run: (data: z.infer<S>) => Promise<unknown>
) {
  ipcMain.handle(
    channel,
    rateLimited(s3SyncRateLimiter, async (e: Electron.IpcMainInvokeEvent, payload: unknown) => {
      assertTrustedSender(channel, e);
      const parsed = schema.safeParse(payload);
      if (!parsed.success) return { ok: false, error: 'Invalid bucket sync request.' };
      try {
        return { ok: true, result: await run(parsed.data) };
      } catch (error) {
        // Messages from the shared client never carry credentials or signed URLs.
        return { ok: false, error: error instanceof Error ? error.message : 'Bucket sync failed.' };
      }
    })
  );
}

export function registerS3SyncIPC(): void {
  command(IPC.s3Sync.bind, S3SyncBindSchema, (data) => s3SyncBind(data as S3SyncBindInput));
  command(IPC.s3Sync.list, S3SyncCollectionIdSchema.partial(), () => s3SyncList());
  command(IPC.s3Sync.sync, S3SyncRunSchema, (data) =>
    s3SyncRun({
      collectionId: data.collectionId,
      collection: data.collection as unknown as Collection,
      ...(data.resolutions ? { resolutions: data.resolutions } : {}),
    })
  );
  command(IPC.s3Sync.unbind, S3SyncCollectionIdSchema, ({ collectionId }) =>
    s3SyncUnbind(collectionId)
  );
}

export function unregisterS3SyncIPC(): void {
  for (const channel of Object.values(IPC.s3Sync)) ipcMain.removeHandler(channel);
}
