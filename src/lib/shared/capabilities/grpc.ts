// Capability rows: gRPC (native, Connect, gRPC-Web).
// Order is significant: it is the row order of docs/CAPABILITY_MATRIX.md.
import type { CapabilityRow } from './types';

export const GRPC_CAPABILITIES = {
  'grpc.basic': {
    label: 'gRPC unary + streaming',
    web: true,
    desktop: true,
    notes:
      'Web uses Connect transport (unary via /api/grpc; server-streaming connects directly, CORS permitting) — client/bidi streaming is desktop-only; desktop uses native gRPC with a Connect-protocol fallback only when the server refuses native gRPC (4xx except 408/429, 501, 505 — never on transient 5xx); the CLI auto mode is Connect-only and says so when a server refuses it, and the CLI runs unary and server-streaming calls (Connect or gRPC-Web) and client/bidi streams over Connect on HTTP/2, half-duplex like a collection run (all messages sent, then the replies read); desktop gRPC dials the DNS-pinned address directly, so a Settings proxy that applies to the target fails closed ("Configured … proxy cannot be honored") instead of being bypassed',
  },
  'grpc.auth.wsse': {
    label: 'WSSE UsernameToken auth as gRPC metadata',
    web: true,
    desktop: true,
    notes:
      'A fresh x-wsse header (nonce, created time, digest) for every call, reflection calls included, alongside Bearer, Basic, API key and OAuth 2.0 metadata (#1098). It is built at the wire (ADR-0016): by the Worker relay on web, the main process on desktop (keychain-stored passwords too), the browser only for its direct server-streaming connection, and the CLI. Web needs an inline or variable password. OAuth 1.0, Digest and NTLM are refused for gRPC',
  },
  'grpc.auth.sigv4': {
    label: 'AWS SigV4 auth for gRPC calls',
    web: false,
    desktop: true,
    notes:
      'Signed per call and per transport attempt (reflection too) with x-amz-content-sha256: UNSIGNED-PAYLOAD over POST, the method path and host, as VPC Lattice requires (#1098). Signed at the wire (ADR-0016): by the desktop main process (keychain-stored secret keys too) and by the CLI. The web relays do not sign it, so web refuses the call with the reason instead of sending it unsigned',
  },
  'grpc.reflection': {
    label: 'gRPC reflection',
    web: true,
    desktop: true,
    notes:
      'Web reflects Connect-protocol servers (v1, falling back to v1alpha only when the server has no v1 service: 404 / 501 / UNIMPLEMENTED / NOT_FOUND) via /api/grpc/reflection; the bidi RPC needs an HTTP/2 upstream hop (self-host negotiates h2 over TLS) — gRPC-only servers need desktop. Every platform walks the import closure (fileByFilename) so the saved descriptor set is complete',
  },
  'grpc.web': {
    label: 'gRPC-Web wire protocol (per-request selector)',
    web: true,
    desktop: true,
    notes:
      'Unary + server-streaming to gRPC-Web endpoints (e.g. Envoy grpc_web); needs reflection or a .proto. Web/self-host relay via /api/grpc-web (binary or grpc-web-text, messages streamed as they arrive); desktop pins connect-node gRPC-Web (binary only). The same selector pins native gRPC (desktop only) or Connect. A unary reply must carry exactly one message on every platform (UNIMPLEMENTED otherwise, as connect-es reports). Size cap: 10 MB per message in the app (web relay and desktop), so a long server stream is not cut short (#879); the web/self-host relay also bounds the stream total at 256 MB, and the CLI, which buffers the whole stream, also caps the stream total at 10 MB.',
  },
} as const satisfies Record<string, CapabilityRow>;
