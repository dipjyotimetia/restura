import { v4 as uuid } from 'uuid';
import type { GrpcMethodType, KeyValue, WebSocketPresetFormat } from '@/types';

/**
 * Format-neutral pieces of the native gRPC / WebSocket mapping for Insomnia
 * and Bruno (#909), shared by the importers and the exporters.
 */

/** `/pkg.Service/Method` (Insomnia `protoMethodName`, Bruno `method`) → service + method. */
export function splitGrpcMethodPath(path: string): { service: string; method: string } {
  const trimmed = path.trim().replace(/^\/+/, '');
  const slash = trimmed.lastIndexOf('/');
  if (slash === -1) return { service: '', method: trimmed };
  return { service: trimmed.slice(0, slash), method: trimmed.slice(slash + 1) };
}

/** Inverse of {@link splitGrpcMethodPath}; empty when there is no method. */
export function grpcMethodPath(service: string, method: string): string {
  if (!method) return '';
  return service ? `/${service}/${method}` : `/${method}`;
}

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:\/|$)/i;

/**
 * A source gRPC URL as a Restura one. `grpc://` / `grpcs://` become
 * `http://` / `https://`, which every Restura backend dials the same way
 * (plaintext / TLS) and which the web build accepts too. A bare
 * `host:port` gets the scheme the source tool assumes: Insomnia always dials
 * it in plaintext; Bruno uses TLS except on loopback. A URL that starts with a
 * template (`{{host}}`) is left alone.
 */
export function grpcUrlToRestura(url: string, bare: 'plaintext' | 'tls-unless-loopback'): string {
  const trimmed = url.trim();
  const scheme = /^grpc(s?):\/\//i.exec(trimmed);
  if (scheme) return `http${scheme[1] ? 's' : ''}://${trimmed.slice(scheme[0].length)}`;
  if (trimmed === '' || trimmed.startsWith('{{') || /^[a-z][\w+.-]*:\/\//i.test(trimmed))
    return trimmed;
  const tls = bare === 'tls-unless-loopback' && !LOOPBACK.test(trimmed);
  return `${tls ? 'https' : 'http'}://${trimmed}`;
}

/**
 * A Restura gRPC URL for Insomnia, which turns TLS on only for `grpcs://`
 * (an `https://` URL would be dialled in plaintext there).
 */
export function grpcUrlToInsomnia(url: string): string {
  return url.replace(/^http(s?):\/\//i, (_match, tls: string) => `grpc${tls ? 's' : ''}://`);
}

const BRUNO_METHOD_TYPES: Record<string, GrpcMethodType> = {
  unary: 'unary',
  'server-streaming': 'server-streaming',
  'client-streaming': 'client-streaming',
  'bidi-streaming': 'bidirectional-streaming',
};

/** Bruno `methodType` → Restura; absent or unknown is unary (re-derived from the schema). */
export function grpcMethodTypeFromBruno(value: unknown): GrpcMethodType {
  return (typeof value === 'string' && BRUNO_METHOD_TYPES[value]) || 'unary';
}

/** Restura method type → Bruno `methodType`. */
export function grpcMethodTypeToBruno(value: GrpcMethodType): string {
  return value === 'bidirectional-streaming' ? 'bidi-streaming' : value;
}

/** The `{ … }` body that starts at `open` (an index of `{`), braces balanced. */
function braceBlock(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The streaming kind of `service`/`method` read from `.proto` source, for
 * formats that keep the proto but not the method type (Insomnia). Unary when
 * the method is not found; the builder re-derives it from the schema anyway.
 */
export function protoMethodType(
  protoText: string,
  service: string,
  method: string
): GrpcMethodType {
  const shortService = service.slice(service.lastIndexOf('.') + 1);
  const header = new RegExp(`\\bservice\\s+${escapeRegExp(shortService)}\\s*\\{`).exec(protoText);
  if (!header || !method) return 'unary';
  const body = braceBlock(protoText, header.index + header[0].length - 1);
  const rpc = new RegExp(
    `\\brpc\\s+${escapeRegExp(method)}\\s*\\(\\s*(stream\\s+)?[\\w.]+\\s*\\)\\s*returns\\s*\\(\\s*(stream\\s+)?`
  ).exec(body);
  if (!rpc) return 'unary';
  const [, clientStream, serverStream] = rpc;
  if (clientStream && serverStream) return 'bidirectional-streaming';
  if (clientStream) return 'client-streaming';
  return serverStream ? 'server-streaming' : 'unary';
}

/** A source message type (Bruno `json` / `text` / `xml`, an Insomnia mime type) → Restura format. */
export function webSocketFormat(type: unknown): WebSocketPresetFormat {
  return typeof type === 'string' && /json/i.test(type) ? 'json' : 'text';
}

const SUBPROTOCOL_HEADER = 'sec-websocket-protocol';

/**
 * Insomnia and Bruno offer WebSocket subprotocols as `Sec-WebSocket-Protocol`
 * handshake headers; Restura keeps them in `protocols`. Enabled headers move
 * there (comma lists split); disabled ones stay headers.
 */
export function splitSubprotocols(headers: KeyValue[]): {
  headers: KeyValue[];
  protocols: string[];
} {
  const protocols: string[] = [];
  const rest = headers.filter((header) => {
    if (!header.enabled || header.key.toLowerCase() !== SUBPROTOCOL_HEADER) return true;
    protocols.push(
      ...header.value
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    );
    return false;
  });
  return { headers: rest, protocols };
}

/** Inverse of {@link splitSubprotocols}: one header row, or none. */
export function subprotocolHeaders(protocols: readonly string[]): KeyValue[] {
  if (protocols.length === 0) return [];
  return [
    { id: uuid(), key: 'Sec-WebSocket-Protocol', value: protocols.join(', '), enabled: true },
  ];
}
