import {
  type ReflectDescriptorsResult,
  reflectServiceDescriptors,
} from '@shared/protocol/grpc-reflection-descriptors';
import {
  diffGrpcRegistries,
  type GrpcSchemaChange,
  registryFromSnapshot,
} from '@shared/protocol/grpc-schema-drift';
import type { GrpcRequest } from '@shared/types';
import { h2UndiciFetcher } from '../undiciFetcher';
import type { ExecuteOptions } from './types';

/**
 * `restura run --fail-on-schema-drift` (#1100): compare a gRPC request's saved
 * schema snapshot with what the server reflects now, with the shared
 * buf-breaking-style classifier the app's drift banner uses (#937).
 *
 * - `breaking` (the default) fails the request on a breaking change only; the
 *   non-breaking ones are still listed. `any` fails on every change.
 * - A request with no saved snapshot has nothing to compare and is not checked.
 * - When reflection can't answer (no reflection service, a gRPC-Web-only
 *   endpoint, a network failure) the check fails with the reason: the flag
 *   asks for a verdict, and a run that could not check must not pass as clean.
 *
 * Reflection goes over Connect on HTTP/2 (a bidi stream), with the request's
 * own metadata and auth, as the app's reflection does (#887). One reflection
 * per request per run: iterations reuse it.
 */

export type SchemaDriftMode = 'breaking' | 'any';

export interface GrpcSchemaDriftCheck {
  /** `error`: the check could not run (see `reason`); it fails the request. */
  status: 'pass' | 'fail' | 'error';
  breaking: number;
  nonBreaking: number;
  /** Breaking first, then by path. */
  changes: GrpcSchemaChange[];
  reason?: string;
}

export type GrpcDriftCache = Map<string, Promise<ReflectDescriptorsResult>>;

const REFLECTION_TIMEOUT_MS = 30_000;

function errorCheck(reason: string): GrpcSchemaDriftCheck {
  return { status: 'error', breaking: 0, nonBreaking: 0, changes: [], reason };
}

/** The call as it was sent: reflection reuses its URL, metadata and auth. */
export interface DriftCallContext {
  request: GrpcRequest;
  url: string;
  /** Fresh metadata per use, so a per-call WSSE token is never replayed. */
  metadata: () => Record<string, string>;
  /** AWS SigV4 metadata for a call to `methodUrl` (empty for other auth). */
  sigV4: (methodUrl: string) => Promise<Record<string, string>>;
}

export async function checkGrpcSchemaDrift(
  call: DriftCallContext,
  opts: ExecuteOptions,
  cacheKey: string
): Promise<GrpcSchemaDriftCheck | undefined> {
  const { request: req, url, metadata } = call;
  const mode = opts.schemaDrift;
  if (!mode || !req.schema) return undefined;
  if (opts.proxy) {
    return errorCheck(
      'Schema drift is checked with server reflection over HTTP/2, which --proxy cannot carry.'
    );
  }
  let saved: ReturnType<typeof registryFromSnapshot>;
  try {
    saved = registryFromSnapshot(req.schema);
  } catch (err) {
    return errorCheck(
      `The saved schema snapshot can't be decoded: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const key = `${cacheKey}\n${url}\n${req.service}`;
  let pending = opts.grpcDriftCache?.get(key);
  if (!pending) {
    pending = reflectServiceDescriptors(
      {
        url,
        symbol: req.service,
        metadata: metadata(),
        timeout: Math.min(opts.timeoutMs, REFLECTION_TIMEOUT_MS),
      },
      h2UndiciFetcher(opts.allowLocalhost, opts.allowPrivateIps === true, opts.tls),
      {
        allowLocalhost: opts.allowLocalhost,
        allowPrivateIPs: opts.allowPrivateIps === true,
        signRequest: call.sigV4,
      }
    );
    opts.grpcDriftCache?.set(key, pending);
  }
  const reflected = await pending;
  if (!reflected.ok) {
    return errorCheck(
      `Could not reflect ${req.service} to check for schema drift: ${reflected.error}`
    );
  }

  let diff: ReturnType<typeof diffGrpcRegistries>;
  try {
    diff = diffGrpcRegistries(
      saved,
      registryFromSnapshot({ kind: 'descriptors', descriptors: reflected.descriptors })
    );
  } catch (err) {
    return errorCheck(
      `The reflected schema can't be decoded: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const failed = mode === 'any' ? diff.changes.length > 0 : diff.breaking > 0;
  return {
    status: failed ? 'fail' : 'pass',
    breaking: diff.breaking,
    nonBreaking: diff.nonBreaking,
    changes: diff.changes,
  };
}

/** Most changes listed in a failed assertion; the JSON report carries them all. */
const MAX_LISTED_CHANGES = 20;

/** Assertion text for a failed or errored check: counts, then one change per line. */
export function formatSchemaDrift(check: GrpcSchemaDriftCheck): string {
  if (check.status === 'error') return check.reason ?? 'Schema drift check failed';
  const lines = [
    `${check.breaking} breaking and ${check.nonBreaking} non-breaking change(s) since the schema was saved:`,
    ...check.changes
      .slice(0, MAX_LISTED_CHANGES)
      .map((c) => `${c.severity === 'breaking' ? '✗' : '•'} ${c.rule} ${c.path}: ${c.message}`),
  ];
  const more = check.changes.length - MAX_LISTED_CHANGES;
  if (more > 0) lines.push(`… and ${more} more`);
  lines.push('Re-run reflection in the app and save the request to accept the new schema.');
  return lines.join('\n');
}
