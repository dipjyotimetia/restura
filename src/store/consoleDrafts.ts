/**
 * What a captured console entry can be turned back into: an editor draft, a
 * cURL command, an HTTP export. Drafts never carry credentials and never send.
 */
import { checkHttpMethod } from '@shared/protocol/http-method';
import { v4 as uuidv4 } from 'uuid';
import { escapeShell, needsGloboff, shellMethodWord } from '@/lib/shared/codeGenerators/types';
import {
  isConsoleCredentialHeader,
  isMaskedRow,
  sanitizeConsoleEntry,
  sanitizeConsoleUrl,
} from '@/lib/shared/console-sanitization';
import type { FormDataItem, GrpcRequest, HttpMethod, HttpRequest, RequestBody } from '@/types';
import type { ConsoleEntry, ConsoleProtocol } from './useConsoleStore';

/** Explicit console action policy. Frames are evidence only and never replayable. */
export const CONSOLE_PROTOCOL_ACTIONS: Record<
  ConsoleProtocol,
  { openNativeDraft: boolean; copyCode: boolean; exportHttp: boolean }
> = {
  http: { openNativeDraft: true, copyCode: true, exportHttp: true },
  graphql: { openNativeDraft: true, copyCode: true, exportHttp: true },
  grpc: { openNativeDraft: true, copyCode: false, exportHttp: false },
  mcp: { openNativeDraft: true, copyCode: false, exportHttp: false },
  sse: { openNativeDraft: false, copyCode: false, exportHttp: false },
  websocket: { openNativeDraft: false, copyCode: false, exportHttp: false },
  socketio: { openNativeDraft: false, copyCode: false, exportHttp: false },
  kafka: { openNativeDraft: false, copyCode: false, exportHttp: false },
  mqtt: { openNativeDraft: false, copyCode: false, exportHttp: false },
};

export function getConsoleEntryActions(entry: ConsoleEntry): {
  openNativeDraft: boolean;
  copyCode: boolean;
  exportHttp: boolean;
} {
  const actions = CONSOLE_PROTOCOL_ACTIONS[entry.protocol ?? 'http'];
  return {
    ...actions,
    openNativeDraft: actions.openNativeDraft && entry.nativeDraft !== undefined,
  };
}

/**
 * Reconstruct a credential-free HTTP editor draft. Only native HTTP evidence
 * is convertible; other protocols must stay in their own editor shape.
 */
export function entryToHttpRequest(entry: ConsoleEntry): HttpRequest | null {
  if (entry.nativeDraft?.kind !== 'http') return null;
  return shapeToHttpRequest(
    entry.nativeDraft.method,
    entry.nativeDraft.url,
    entry.nativeDraft.headers,
    draftBody(entry)
  );
}

/** The captured body as an editor body: same body type, same rows. */
function draftBody(entry: ConsoleEntry): RequestBody | undefined {
  const { bodyType, formData } = entry.request;
  const raw = entry.nativeDraft?.kind === 'http' ? entry.nativeDraft.body : undefined;
  const row = (key: string, value: string): FormDataItem => ({
    id: uuidv4(),
    key,
    value,
    enabled: !isMaskedRow(key, value),
    type: 'text',
  });
  if (bodyType === 'form-data' && formData) {
    return {
      type: 'form-data',
      formData: formData.map((field) =>
        field.fileName === undefined
          ? row(field.name, field.value)
          : // The bytes were never captured: the row is there to pick the file again.
            { ...row(field.name, ''), type: 'file', enabled: false }
      ),
    };
  }
  if (bodyType === 'x-www-form-urlencoded') {
    return {
      type: 'x-www-form-urlencoded',
      formData: [...new URLSearchParams(raw ?? '')].map(([key, value]) => row(key, value)),
    };
  }
  if (bodyType === 'binary') return { type: 'binary' };
  if ((bodyType === 'json' || bodyType === 'text' || bodyType === 'xml') && raw !== undefined) {
    return { type: bodyType, raw };
  }
  return raw === undefined ? undefined : sniffBody(raw);
}

/** Entries captured without a body type (older ones, the disk log): guess from the text. */
function sniffBody(raw: string): RequestBody {
  if (!raw) return { type: 'none' };
  const trimmed = raw.trim();
  const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[');
  return { type: looksJson ? 'json' : 'text', raw };
}

/** Reconstruct a GraphQL editor request without downgrading it to an HTTP tab. */
export function entryToGraphqlRequest(entry: ConsoleEntry): HttpRequest | null {
  const draft = entry.nativeDraft;
  if (draft?.kind !== 'graphql') return null;
  const request = shapeToHttpRequest(
    entry.request.method === 'GET' ? 'GET' : 'POST',
    draft.url,
    draft.headers,
    // The editor keeps the document, variables and operation apart; an envelope
    // in `raw` would land in the query editor as a syntax error.
    {
      type: 'graphql',
      raw: draft.query,
      graphqlVariables: draft.variables,
      ...(draft.operationName !== undefined && { graphqlOperationName: draft.operationName }),
    }
  );
  return { ...request, name: 'Console GraphQL Draft' };
}

/**
 * The request a code generator prints: what went over the wire. For GraphQL that
 * is the JSON envelope, or for a GET the URL that carries the operation.
 */
export function entryToCodeRequest(entry: ConsoleEntry): HttpRequest | null {
  if (entry.nativeDraft?.kind !== 'graphql') {
    const request = entryToHttpRequest(entry);
    // Generators print `raw`; the editor's rows are only for the draft.
    if (request?.body.type !== 'x-www-form-urlencoded') return request;
    const raw = entry.request.body ?? '';
    return { ...request, body: { type: 'x-www-form-urlencoded', raw } };
  }
  const { method, body } = entry.request;
  return shapeToHttpRequest(
    method,
    entry.resolvedUrl ?? entry.request.url,
    entry.nativeDraft.headers,
    body === undefined ? undefined : { type: 'json', raw: body }
  );
}

/**
 * Multipart fields in the generators' own shape, plus the headers without the
 * captured Content-Type: each client writes that one, because it picks the boundary.
 */
export function entryToCodeForm(entry: ConsoleEntry):
  | {
      formData: { key: string; value: string; type: 'text' | 'file' }[];
      headers: Record<string, string>;
    }
  | undefined {
  const { bodyType, formData, headers } = entry.request;
  if (bodyType !== 'form-data') return undefined;
  return {
    formData: (formData ?? []).map(({ name, value, fileName }) =>
      fileName === undefined
        ? { key: name, value, type: 'text' }
        : { key: name, value: fileName, type: 'file' }
    ),
    headers: Object.fromEntries(
      Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'content-type')
    ),
  };
}

/** gRPC drafts deliberately include no descriptors: discovery/upload is still required before send. */
export function entryToGrpcRequest(entry: ConsoleEntry): GrpcRequest | null {
  const draft = entry.nativeDraft;
  if (draft?.kind !== 'grpc') return null;
  return {
    id: uuidv4(),
    name: 'Console gRPC Draft',
    type: 'grpc',
    methodType: draft.methodType ?? 'unary',
    url: draft.url,
    service: draft.service,
    method: draft.method,
    metadata: Object.entries(draft.metadata).map(([key, value]) => ({
      id: uuidv4(),
      key,
      value,
      enabled: !isMaskedRow(key, value),
    })),
    message: draft.message,
    auth: { type: 'none' },
  };
}

export function isHttpExportCompatible(entry: ConsoleEntry): boolean {
  return getConsoleEntryActions(entry).exportHttp;
}

/**
 * Same conversion, lighter input — used by the disk log tab, which only knows
 * method + URL (Electron's file-backed log records no headers or bodies).
 */
export function diskEntryToHttpRequest(method: string, url: string): HttpRequest {
  return shapeToHttpRequest(method, sanitizeConsoleUrl(url), {}, undefined);
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

function shapeToHttpRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: RequestBody | undefined
): HttpRequest {
  // The `Host` that only repeats the URL was added for display. A redacted value is kept as
  // a disabled row: it shows what is missing, and `[REDACTED]` is never sent.
  const headerList = Object.entries(headers)
    .filter(([key, value]) => key.toLowerCase() !== 'host' || value !== hostOf(url))
    .map(([key, value]) => ({
      id: uuidv4(),
      key,
      value,
      enabled: !isMaskedRow(key, value),
    }));
  // A captured/disk-log method is untrusted text: normalise it when it is a
  // sendable method token. Otherwise keep it as captured so the wire policy
  // refuses it visibly on send, rather than silently rewriting it to GET
  // (which would send a different request than the one recorded).
  const checked = checkHttpMethod(method);
  const httpMethod: HttpMethod = checked.ok ? checked.method : method.trim() || 'GET';
  return {
    id: uuidv4(),
    name: `${httpMethod} ${url}`,
    type: 'http',
    method: httpMethod,
    url,
    headers: headerList,
    params: [],
    body: body ?? { type: 'none' },
    auth: { type: 'none' },
  };
}

/**
 * Build a `curl` command equivalent to a captured console entry. Used by the
 * entry "Copy as cURL" action; intentionally tighter than the full
 * `codeGenerators/curl.ts` (which needs resolved env vars and settings — a
 * ConsoleEntry already holds the resolved request as it went on the wire).
 */
export function entryToCurl(entry: ConsoleEntry): string {
  if (!isHttpExportCompatible(entry)) return '';
  const safe = sanitizeConsoleEntry(entry);
  // A curl command needs the real URL — `entry.request.url` may still be an
  // unresolved `{{var}}` template.
  const url = safe.resolvedUrl ?? safe.request.url;
  const glob = needsGloboff(url) ? '--globoff ' : '';
  const parts = [`curl -X ${shellMethodWord(safe.request.method)} ${glob}${escapeShell(url)}`];
  const { bodyType, formData } = safe.request;
  for (const [key, value] of Object.entries(safe.request.headers)) {
    if (isConsoleCredentialHeader(key)) continue;
    // curl writes the multipart Content-Type itself: only it knows the boundary.
    if (formData && key.toLowerCase() === 'content-type') continue;
    // `-H 'Key:'` tells curl to leave the header out; `Key;` sends it empty.
    parts.push(`-H ${escapeShell(value === '' ? `${key};` : `${key}: ${value}`)}`);
  }
  for (const field of formData ?? []) {
    // `--form-string` keeps a leading `@` or `<` literal; `-F name=@file` uploads.
    parts.push(
      field.fileName === undefined
        ? `--form-string ${escapeShell(`${field.name}=${field.value}`)}`
        : `-F ${escapeShell(`${field.name}=@"${field.fileName.replace(/["\\]/g, '\\$&')}"`)}`
    );
  }
  if (bodyType === 'binary') parts.push('--data-binary @file');
  if (safe.request.body) {
    // `-d @file` reads a file; `--data-raw` sends the body verbatim.
    parts.push(`--data-raw ${escapeShell(safe.request.body)}`);
  }
  return parts.join(' \\\n  ');
}
