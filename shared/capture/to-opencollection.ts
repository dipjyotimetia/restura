/**
 * Export a (already-redacted) capture session to an OpenCollection v1.0.0
 * document. The document shape is declared locally rather than imported from
 * `src/lib/opencollection` because `shared/` must not depend on `src/`; the
 * shape matches the published schema and is validated against it in tests.
 *
 * Callers MUST pass a session whose exchanges have been through
 * `redactExchange` so no plaintext secrets land in the export.
 */
import { isMaskedBase64, redactExchange } from './secret-extractor';
import type { CapturedBody, CapturedExchange, CaptureSession } from './types';

interface OcHeader {
  name: string;
  value: string;
}

interface OcHttpItem {
  info: { type: 'http'; name: string; description?: string };
  http: {
    method: string;
    url: string;
    headers?: OcHeader[];
    body?: { raw: { format: string; value: string } };
  };
}

interface OcGraphqlItem {
  info: { type: 'graphql'; name: string };
  graphql: { url: string; query?: string; variables?: string; headers?: OcHeader[] };
}

interface OcWebsocketItem {
  info: { type: 'websocket'; name: string };
  websocket: { url: string; headers?: OcHeader[] };
}

/**
 * An event stream, in the slot Restura's own exports use: OpenCollection has no
 * item for one.
 */
interface OcSseEntry {
  info: { name: string };
  sse: { url: string; headers: OcHeader[] };
}

type OcItem = OcHttpItem | OcGraphqlItem | OcWebsocketItem;

type OcVariable = { secret: true; name: string } | { name: string; value?: string };

export interface OpenCollectionDoc {
  opencollection: '1.0.0';
  info: { name: string };
  config?: { environments?: { name: string; variables?: OcVariable[] }[] };
  items: OcItem[];
  extensions?: { 'x-restura-sse': OcSseEntry[] };
}

/** How many requests a captured document holds, event streams included. */
export function countCapturedRequests(doc: unknown): number {
  const { items, extensions } = (doc ?? {}) as { items?: unknown; extensions?: unknown };
  const streams = (extensions as Record<string, unknown> | undefined)?.['x-restura-sse'];
  const count = (list: unknown): number => (Array.isArray(list) ? list.length : 0);
  return count(items) + count(streams);
}

function bodyFormat(ex: CapturedExchange): string {
  const ct = ex.request.headers
    .find((h) => h.name.toLowerCase() === 'content-type')
    ?.value.toLowerCase();
  if (ct?.includes('json')) return 'json';
  if (ct?.includes('xml')) return 'xml';
  return 'text';
}

function itemName(ex: CapturedExchange): string {
  if (ex.graphql?.operationName) return ex.graphql.operationName;
  try {
    const { pathname } = new URL(ex.url);
    return `${ex.method} ${pathname}`;
  } catch {
    return `${ex.method} ${ex.url}`;
  }
}

function parseGraphqlBody(text: string | undefined): { query?: string; variables?: string } {
  if (!text) return {};
  try {
    const obj = JSON.parse(text) as { query?: unknown; variables?: unknown };
    return {
      ...(typeof obj.query === 'string' ? { query: obj.query } : {}),
      ...(obj.variables !== undefined ? { variables: JSON.stringify(obj.variables) } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Headers the sender works out for each request. Replaying the captured value
 * breaks the request (a stale length, the handshake key of a closed socket).
 */
const TRANSPORT_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'sec-websocket-extensions',
  'sec-websocket-key',
  'sec-websocket-version',
  'transfer-encoding',
  'upgrade',
]);

function isTransportHeader(name: string): boolean {
  return name.startsWith(':') || TRANSPORT_HEADERS.has(name.toLowerCase());
}

/** Why the body is not the one that was sent. */
function bodyNote(body: CapturedBody | undefined): string | undefined {
  if (body?.truncated) {
    return 'The captured request body was too large to keep, so it is not included.';
  }
  if (body?.base64 !== undefined && isMaskedBase64(body.base64)) {
    return 'A credential in the binary request body was masked, so the body may not be readable.';
  }
  return undefined;
}

/** A stream the app can open again: its SSE client, like `EventSource`, only sends GET. */
function isEventStream(ex: CapturedExchange): boolean {
  return ex.protocol === 'sse' && ex.method === 'GET' && !ex.request.body;
}

function toSseEntry(ex: CapturedExchange): OcSseEntry {
  const headers = ex.request.headers.map(({ name, value }) => ({ name, value }));
  return { info: { name: itemName(ex) }, sse: { url: ex.url, headers } };
}

function toItem(ex: CapturedExchange): OcItem {
  const headers = ex.request.headers.map((h) => ({ name: h.name, value: h.value }));
  if (ex.protocol === 'graphql') {
    // A batch, a persisted query or a GET has no document to put in a GraphQL
    // item; those stay http items, which keep the whole request.
    const document = parseGraphqlBody(ex.request.body?.text);
    if (document.query !== undefined) {
      return {
        info: { type: 'graphql', name: itemName(ex) },
        graphql: { url: ex.url, headers, ...document },
      };
    }
  }
  if (ex.protocol === 'websocket') {
    return { info: { type: 'websocket', name: itemName(ex) }, websocket: { url: ex.url, headers } };
  }
  // rest, grpc-web and a stream answering a POST all export as an http item.
  // grpc-web is HTTP at the wire
  // and a passive capture has no .proto descriptor to decode the binary frame
  // into an OC `grpc` item's `message`, so http is the faithful (replayable) target.
  const { body } = ex.request;
  const description = bodyNote(body);
  const raw =
    body?.base64 !== undefined
      ? { format: 'binary', value: body.base64 }
      : body?.text !== undefined
        ? { format: bodyFormat(ex), value: body.text }
        : undefined;
  return {
    info: {
      type: 'http',
      name: itemName(ex),
      ...(description ? { description } : {}),
    },
    http: {
      method: ex.method,
      url: ex.url,
      headers,
      ...(raw?.value ? { body: { raw } } : {}),
    },
  };
}

/**
 * Convert a session to an OpenCollection document. Idempotently re-redacts each
 * exchange (defence-in-depth) and collects all referenced secrets into a
 * `Captured` environment of secret variables.
 */
export function sessionToOpenCollection(
  session: CaptureSession,
  opts: { name?: string } = {}
): OpenCollectionDoc {
  const secretNames = new Set<string>();
  const items: OcItem[] = [];
  const streams: OcSseEntry[] = [];
  for (const ex of session.exchanges) {
    // Only the request side is exported, so only its secrets become variables.
    const { response: _response, frames: _frames, ...request } = ex;
    const { exchange, secrets } = redactExchange({
      ...request,
      request: {
        ...request.request,
        headers: request.request.headers.filter((h) => !isTransportHeader(h.name)),
      },
    });
    for (const s of secrets) secretNames.add(s.name);
    if (isEventStream(exchange)) streams.push(toSseEntry(exchange));
    else items.push(toItem(exchange));
  }

  const variables: OcVariable[] = [...secretNames].map((name) => ({ secret: true, name }));

  return {
    opencollection: '1.0.0',
    info: { name: opts.name ?? 'Captured Session' },
    ...(variables.length > 0
      ? { config: { environments: [{ name: 'Captured', variables }] } }
      : {}),
    items,
    ...(streams.length > 0 ? { extensions: { 'x-restura-sse': streams } } : {}),
  };
}
