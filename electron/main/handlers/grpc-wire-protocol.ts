// Per-request gRPC wire-protocol pinning for the Electron connect-node data
// plane (#914). Absent = auto: native gRPC with the Connect fallback planned in
// grpc-connect.ts. A pinned protocol yields exactly one transport — no fallback
// (for Connect, one per HTTP version) — over the SAME SSRF-pinned dial + TLS options (supplied by the caller's
// `buildBase`, which keeps this module free of a cycle back to grpc-connect).
import type { Interceptor, Transport } from '@connectrpc/connect';
import {
  compressionGzip,
  createConnectTransport,
  createGrpcTransport,
  createGrpcWebTransport,
} from '@connectrpc/connect-node';
import type { GrpcTlsConfig } from './grpc-credentials';
import type { GrpcHttpVersion } from './grpc-http-version';

/** grpc-web-text is web-only: connect-node implements binary gRPC-Web only. */
export type GrpcWireProtocolChoice = 'grpc' | 'connect' | 'grpc-web';

export interface WireProtocolArgs {
  /** Pin the wire protocol; absent = native gRPC with Connect fallback. */
  wireProtocol?: GrpcWireProtocolChoice;
}

interface PinnableArgs<D> extends WireProtocolArgs {
  url: string;
  dial: D;
  tls?: GrpcTlsConfig;
  useCompression?: boolean;
}

/**
 * The caller's shared transport options. The size caps are required so a pinned
 * transport can never fall back to connect-node's ~4 GiB default (SEC-G1, #929).
 */
export interface PinnedTransportBase {
  baseUrl: string;
  nodeOptions: Record<string, unknown>;
  readMaxBytes: number;
  writeMaxBytes: number;
  /** Per-call request hooks, e.g. AWS SigV4 signing (#1098). */
  interceptors?: Interceptor[];
}

type BuildBase<D> = (
  url: string,
  dial: D,
  tls?: GrpcTlsConfig,
  httpVersion?: GrpcHttpVersion
) => PinnedTransportBase;

/** Build a pinned transport for `t.wireProtocol` over `httpVersion`. */
export function createPinnedTransport<D>(
  t: PinnableArgs<D> & { wireProtocol: GrpcWireProtocolChoice },
  buildBase: BuildBase<D>,
  httpVersion: GrpcHttpVersion
): Transport {
  // baseUrl + pinned-dial nodeOptions + readMaxBytes/writeMaxBytes caps.
  const base = buildBase(t.url, t.dial, t.tls, httpVersion);
  const compression = t.useCompression ? { sendCompression: compressionGzip } : {};
  switch (t.wireProtocol) {
    case 'grpc':
      return createGrpcTransport({ ...base, ...compression });
    case 'connect':
      return createConnectTransport({ ...base, httpVersion, ...compression });
    case 'grpc-web':
      // gRPC-Web endpoints (e.g. Envoy's grpc_web filter) are HTTP/1.1.
      return createGrpcWebTransport({ ...base, httpVersion: '1.1', ...compression });
  }
}

/** The transport plan for a pinned call, or null when the call is on auto. */
export function pinnedTransportPlan<D>(
  t: PinnableArgs<D>,
  buildBase: BuildBase<D>,
  connectVersions: readonly GrpcHttpVersion[]
): Array<{
  protocol: GrpcWireProtocolChoice;
  httpVersion: GrpcHttpVersion;
  transport: Transport;
}> | null {
  if (!t.wireProtocol) return null;
  const wireProtocol = t.wireProtocol;
  const versions: readonly GrpcHttpVersion[] =
    wireProtocol === 'connect' ? connectVersions : [wireProtocol === 'grpc' ? '2' : '1.1'];
  return versions.map((httpVersion) => ({
    protocol: wireProtocol,
    httpVersion,
    transport: createPinnedTransport({ ...t, wireProtocol }, buildBase, httpVersion),
  }));
}
