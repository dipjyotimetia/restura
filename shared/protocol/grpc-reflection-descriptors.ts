/**
 * A service's complete FileDescriptorSet from server reflection, over the
 * shared Connect reflection core (`grpc-reflection-proxy.ts`): the file that
 * defines the symbol, then every import it names (`fileByFilename`) until the
 * import graph is closed — the same closure the app saves as a request's schema
 * snapshot, so the two can be diffed (`grpc-schema-drift.ts`, #937 / #1100).
 *
 * Backend-agnostic: the caller supplies the fetcher. Reflection is a bidi
 * stream, so Connect servers answer it only over HTTP/2 (the CLI passes its
 * `h2UndiciFetcher`). A missing import is skipped, as the app does: a
 * well-known type is back-filled by the registry, and anything else surfaces
 * when the set is decoded.
 */
import { fromBinary } from '@bufbuild/protobuf';
import { FileDescriptorProtoSchema } from '@bufbuild/protobuf/wkt';
import {
  type ExecuteGrpcReflectionOptions,
  executeGrpcReflectionProxy,
} from './grpc-reflection-proxy';
import type { GrpcWsseCredential } from './grpc-schema';
import { base64ToBytes } from './grpc-web-framing';
import type { Fetcher } from './types';

export interface ReflectDescriptorsSpec {
  url: string;
  /** Fully-qualified symbol to reflect, usually the service (`pkg.Service`). */
  symbol: string;
  metadata?: Record<string, string>;
  /** Per reflection round-trip, in ms. */
  timeout?: number;
  wsse?: GrpcWsseCredential;
}

export type ReflectDescriptorsResult =
  | { ok: true; descriptors: string[] }
  | { ok: false; error: string };

/** Bound on `fileByFilename` round-trips, so a hostile server can't loop us. */
const MAX_FILES = 500;

interface ReflectionReply {
  fileDescriptorResponse?: { fileDescriptorProto?: unknown };
  errorResponse?: { errorCode?: number; errorMessage?: string };
}

function filesOf(reply: ReflectionReply): string[] {
  const files = reply.fileDescriptorResponse?.fileDescriptorProto;
  return Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string') : [];
}

export async function reflectServiceDescriptors(
  spec: ReflectDescriptorsSpec,
  fetcher: Fetcher,
  options: ExecuteGrpcReflectionOptions
): Promise<ReflectDescriptorsResult> {
  const ask = async (
    request: { fileContainingSymbol: string } | { fileByFilename: string }
  ): Promise<{ ok: true; reply: ReflectionReply } | { ok: false; error: string }> => {
    const result = await executeGrpcReflectionProxy(
      {
        url: spec.url,
        request,
        ...(spec.metadata ? { metadata: spec.metadata } : {}),
        ...(spec.timeout ? { timeout: spec.timeout } : {}),
        ...(spec.wsse ? { wsse: spec.wsse } : {}),
      },
      fetcher,
      options
    );
    if (!result.ok) return { ok: false, error: result.payload.error };
    return { ok: true, reply: result.response as ReflectionReply };
  };

  const first = await ask({ fileContainingSymbol: spec.symbol });
  if (!first.ok) return first;
  if (first.reply.errorResponse) {
    const message = first.reply.errorResponse.errorMessage || 'reflection error';
    return { ok: false, error: `Reflection could not find ${spec.symbol}: ${message}` };
  }

  const byName = new Map<string, string>();
  const needed: string[] = [];
  const ingest = (encoded: string): void => {
    let name: string;
    let deps: string[];
    try {
      const fd = fromBinary(FileDescriptorProtoSchema, base64ToBytes(encoded));
      name = fd.name || `anon-${byName.size}`;
      deps = fd.dependency;
    } catch (err) {
      throw new Error(
        `Reflection returned an undecodable file descriptor: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (byName.has(name)) return;
    byName.set(name, encoded);
    for (const dep of deps) if (!byName.has(dep)) needed.push(dep);
  };

  try {
    const initial = filesOf(first.reply);
    if (initial.length === 0) {
      return { ok: false, error: `Reflection returned no file descriptors for ${spec.symbol}` };
    }
    initial.forEach(ingest);
    const tried = new Set<string>();
    while (needed.length > 0 && tried.size < MAX_FILES && !options.signal?.aborted) {
      const filename = needed.shift() as string;
      if (byName.has(filename) || tried.has(filename)) continue;
      tried.add(filename);
      const dep = await ask({ fileByFilename: filename });
      if (dep.ok) filesOf(dep.reply).forEach(ingest);
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  return { ok: true, descriptors: [...byName.values()] };
}
