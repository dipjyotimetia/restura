/**
 * `restura run s3://bucket/prefix/<collectionId>`: read-only pull of a
 * collection synced to an S3-compatible bucket (ADR 0047, phase 4).
 *
 * Downloads the current revision through the shared S3 client (SigV4, the
 * SSRF-guarded undici fetcher), verifies every file against its manifest hash,
 * decrypts with `RESTURA_SYNC_PASSPHRASE` when the bucket is encrypted, writes
 * the OpenCollection directory layout to a private temp directory and hands
 * that directory to `loadCollection`. Never writes to the bucket.
 *
 * Credentials come from the standard AWS chain (env, shared config/SSO,
 * web identity, container/instance metadata) and are never printed.
 */
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { Fetcher } from '@shared/protocol/types';
import { pullRemoteFiles } from '@shared/sync/engine';
import { deriveSyncKeys } from '@shared/sync/engine-crypto';
import { isSafeLayoutPath } from '@shared/sync/engine-layout';
import {
  createS3Client,
  createSigningTransport,
  readSyncKdf,
  type S3Credentials,
  S3SyncProvider,
} from '@shared/sync/s3';
import { awsSignInOptions } from './envProxy.js';
import { guardedUndiciFetcher } from './undiciFetcher.js';

export const S3_COLLECTION_SCHEME = 's3://';

export function isS3CollectionUrl(target: string): boolean {
  return target.startsWith(S3_COLLECTION_SCHEME);
}

export interface S3CollectionRef {
  bucket: string;
  prefix: string;
  collectionId: string;
}

/** `s3://bucket/a/b/<collectionId>` → bucket, prefix `a/b`, collection id. */
export function parseS3CollectionUrl(target: string): S3CollectionRef {
  if (!isS3CollectionUrl(target)) throw new Error('Not an s3:// collection URL.');
  const segments = target
    .slice(S3_COLLECTION_SCHEME.length)
    .split('/')
    .filter((s) => s.length > 0);
  if (segments.length < 2) {
    throw new Error('Expected s3://<bucket>/[prefix/]<collectionId>.');
  }
  const bucket = segments[0] as string;
  const collectionId = segments[segments.length - 1] as string;
  return { bucket, prefix: segments.slice(1, -1).join('/'), collectionId };
}

export interface S3SourceOptions {
  endpoint?: string;
  region?: string;
  pathStyle?: boolean;
  allowLocalhost?: boolean;
  allowPrivateIps?: boolean;
  /** Defaults to `process.env.RESTURA_SYNC_PASSPHRASE`. */
  passphrase?: string;
  /**
   * `--s3-require-encryption`. Also implied by a passphrase: a run that
   * expects an encrypted bucket must not silently accept a plaintext one
   * (an attacker with write access could swap the manifest for plaintext).
   */
  requireEncryption?: boolean;
  /** Tests inject these; production uses the AWS chain and the guarded undici fetcher. */
  credentials?: S3Credentials;
  fetcher?: Fetcher;
  env?: NodeJS.ProcessEnv;
}

async function resolveCredentials(options: S3SourceOptions): Promise<S3Credentials> {
  if (options.credentials) return options.credentials;
  try {
    const creds = await fromNodeProviderChain(awsSignInOptions())();
    return {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      ...(creds.sessionToken ? { sessionToken: creds.sessionToken } : {}),
    };
  } catch {
    throw new Error(
      'No AWS credentials found for the bucket. Set AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, AWS_PROFILE, or another AWS credential source.'
    );
  }
}

/** Downloads and verifies the collection's layout files. */
export async function pullS3CollectionFiles(
  target: string,
  options: S3SourceOptions = {}
): Promise<Record<string, string>> {
  const env = options.env ?? process.env;
  const ref = parseS3CollectionUrl(target);
  const region = options.region ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? 'us-east-1';
  const endpoint = options.endpoint ?? `https://s3.${region}.amazonaws.com`;
  const allowLocalhost = Boolean(options.allowLocalhost);
  const allowPrivateIps = Boolean(options.allowPrivateIps);
  const client = createS3Client({
    transport: createSigningTransport({
      location: {
        endpoint,
        region,
        bucket: ref.bucket,
        addressing: options.pathStyle ? 'path' : 'virtual',
      },
      credentials: await resolveCredentials(options),
      fetcher: options.fetcher ?? guardedUndiciFetcher(allowLocalhost, allowPrivateIps),
      validation: { allowLocalhost, allowPrivateIPs: allowPrivateIps },
    }),
  });
  const provider = new S3SyncProvider({
    client,
    prefix: ref.prefix,
    collectionId: ref.collectionId,
  });
  const manifest = await provider.getManifest();
  if (!manifest) throw new Error(`No synced collection at ${target}.`);
  let encryption: Awaited<ReturnType<typeof deriveSyncKeys>> | undefined;
  const passphrase = options.passphrase ?? env.RESTURA_SYNC_PASSPHRASE;
  if (!manifest.value.encryption && (options.requireEncryption || passphrase)) {
    throw new Error(
      `The bucket collection at ${target} is not encrypted, but encryption was required (${
        options.requireEncryption ? '--s3-require-encryption' : 'a sync passphrase is set'
      }). Refusing to run it.`
    );
  }
  if (manifest.value.encryption) {
    if (!passphrase) {
      throw new Error('This bucket collection is encrypted. Set RESTURA_SYNC_PASSPHRASE.');
    }
    const kdf = await readSyncKdf(client, ref.prefix);
    if (!kdf) throw new Error('The bucket is missing restura-sync.json (encryption settings).');
    encryption = await deriveSyncKeys(passphrase, kdf);
  }
  const pulled = await pullRemoteFiles({
    provider,
    collectionId: ref.collectionId,
    ...(encryption ? { encryption } : {}),
  });
  if (!pulled) throw new Error(`No synced collection at ${target}.`);
  return pulled.files;
}

/** Writes the pulled layout to a fresh temp directory; returns it with a cleanup. */
export async function materializeS3Collection(
  target: string,
  options: S3SourceOptions = {}
): Promise<{ directory: string; cleanup: () => Promise<void> }> {
  const files = await pullS3CollectionFiles(target, options);
  const directory = await mkdtemp(join(tmpdir(), 'restura-s3-'));
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    for (const [path, content] of Object.entries(files)) {
      if (!isSafeLayoutPath(path)) throw new Error('The synced collection has an unsafe path.');
      const full = join(directory, ...path.split('/'));
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content, { encoding: 'utf8', mode: 0o600 });
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  return { directory, cleanup };
}

interface CleanupProcess {
  once(event: 'exit' | 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  listenerCount(event: 'SIGINT' | 'SIGTERM'): number;
  exit(code: number): void;
}

/**
 * Removes a pulled collection's temp directory when the run ends. 'exit'
 * covers normal completion and `run`'s own exits; Ctrl-C (SIGINT) and SIGTERM
 * also remove it right away but do not exit: `run` cancels cooperatively on
 * the first signal so reporters still write their partial output. Only when
 * nothing else handles the signal (it arrived before `run` registered its
 * handlers) does this exit, with the conventional 128 + n code, since a
 * listener disables Node's default signal exit.
 */
export function registerTempDirCleanup(directory: string, proc: CleanupProcess = process): void {
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    rmSync(directory, { recursive: true, force: true });
  };
  proc.once('exit', cleanup);
  const onSignal = (signal: 'SIGINT' | 'SIGTERM', code: number) => () => {
    cleanup();
    if (proc.listenerCount(signal) === 0) proc.exit(code);
  };
  proc.once('SIGINT', onSignal('SIGINT', 130));
  proc.once('SIGTERM', onSignal('SIGTERM', 143));
}
