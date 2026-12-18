import type { ContextRef } from '@/features/ai/store';
import { buildActiveRequestVariableResolution } from '@/lib/shared/activeRequestScopes';
import { keyValuePairsToRecord } from '@/lib/shared/utils';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { KeyValue } from '@/types';

export interface RawSnapshot {
  contextRef: ContextRef;
  request?: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string;
    /** Request kind: http, graphql, grpc, sse, mcp, websocket, kafka, mqtt… */
    protocol?: string;
    /** Auth scheme name only (e.g. "bearer", "oauth2"); never a credential. */
    authType?: string;
    /** Protocol details the model needs (gRPC service/method, MCP transport…). */
    details?: Record<string, string>;
  };
  response?: { status: number; headers: Record<string, string>; body: string };
  /** The previous response to the same request, from history (diff explainer only). */
  previousResponse?: {
    status: number;
    headers: Record<string, string>;
    body: string;
    capturedAt: number;
  };
  environment?: Record<string, string>;
  /**
   * Every value in the request's merged variable scope (globals, environment,
   * collection, folders), so default-mode redaction scrubs a global or
   * collection secret that was interpolated into the URL, headers or body,
   * not only active-environment values. Never rendered.
   */
  scopeValues?: string[];
}

/** Request union members vary; read the common HTTP-ish fields defensively. */
interface RequestLike {
  type?: unknown;
  method?: unknown;
  url?: unknown;
  headers?: unknown;
  metadata?: unknown;
  body?: RequestBodyLike | null;
  auth?: { type?: unknown } | null;
  // gRPC
  service?: unknown;
  methodType?: unknown;
  message?: unknown;
  wireProtocol?: unknown;
  // MCP
  transport?: unknown;
  defaultMethod?: unknown;
  defaultParams?: unknown;
}

/** A loose view of RequestBody covering the body types we can render to text. */
interface RequestBodyLike {
  type?: string;
  raw?: string;
  formData?: Array<{ key?: string; value?: string; enabled?: boolean }>;
  multipartParts?: Array<{ contentType?: string; content?: string }>;
}

/**
 * Per-body cap for the AI context. The whole context travels in one chat
 * message, which the desktop IPC schema caps at 200 000 characters
 * (`AiChatMessageSchema`); an uncapped large response body failed every send
 * with a raw validation error. 32 KiB per body leaves room for both bodies,
 * headers and the environment.
 */
export const AI_CONTEXT_BODY_LIMIT = 32_768;

function capBody(text: string): string {
  if (text.length <= AI_CONTEXT_BODY_LIMIT) return text;
  const dropped = text.length - AI_CONTEXT_BODY_LIMIT;
  return `${text.slice(0, AI_CONTEXT_BODY_LIMIT)}\n…[truncated: ${dropped} more characters]`;
}

function normalizeHeaders(headers: Record<string, string | string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}

/**
 * Render a request body to text for the AI context. `raw` covers json / xml /
 * text / graphql / protobuf; form-data and url-encoded bodies live in
 * `formData`, and multipart bodies in `multipartParts`. Reading only `raw` (the
 * old behavior) sent an empty body for every form/multipart request, so the
 * model never saw the payload it was asked about. Binary bodies have no text
 * representation and are summarized.
 */
function bodyToText(body: RequestBodyLike | null | undefined): string {
  if (!body) return '';
  if (typeof body.raw === 'string' && body.raw.length > 0) return body.raw;
  if (Array.isArray(body.formData) && body.formData.length > 0) {
    return body.formData
      .filter((f) => f.enabled !== false)
      .map((f) => `${f.key ?? ''}=${f.value ?? ''}`)
      .join('\n');
  }
  if (Array.isArray(body.multipartParts) && body.multipartParts.length > 0) {
    return body.multipartParts
      .map((p) => `[part ${p.contentType ?? 'application/octet-stream'}]\n${p.content ?? ''}`)
      .join('\n');
  }
  if (body.type === 'binary') return '(binary body)';
  return '';
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The fields a model needs to reason about a non-HTTP request: without them a
 * gRPC call read as `GET <url>` with no service, method or message, and an
 * MCP request as a bare URL.
 */
function protocolView(request: RequestLike): {
  method: string;
  headers: Record<string, string>;
  body: string;
  details?: Record<string, string>;
} {
  const protocol = text(request.type) ?? 'http';
  const headers = Array.isArray(request.headers)
    ? keyValuePairsToRecord(request.headers as KeyValue[])
    : {};
  if (protocol === 'grpc') {
    const details: Record<string, string> = {};
    const service = text(request.service);
    const method = text(request.method);
    if (service) details.service = service;
    if (method) details.method = method;
    if (text(request.methodType)) details.methodType = text(request.methodType)!;
    if (text(request.wireProtocol)) details.wireProtocol = text(request.wireProtocol)!;
    return {
      method: 'GRPC',
      headers: Array.isArray(request.metadata)
        ? keyValuePairsToRecord(request.metadata as KeyValue[])
        : {},
      body: text(request.message) ?? '',
      details,
    };
  }
  if (protocol === 'mcp') {
    const details: Record<string, string> = {};
    if (text(request.transport)) details.transport = text(request.transport)!;
    if (text(request.defaultMethod)) details.jsonRpcMethod = text(request.defaultMethod)!;
    return {
      method: 'MCP',
      headers,
      body: text(request.defaultParams) ?? '',
      details,
    };
  }
  const body = request.body ?? null;
  const details: Record<string, string> = {};
  if (body?.type === 'graphql') {
    const vars = (body as { graphqlVariables?: unknown }).graphqlVariables;
    if (text(vars)) details.graphqlVariables = text(vars)!;
  }
  return {
    method: typeof request.method === 'string' ? request.method : protocol === 'sse' ? 'SSE' : '',
    headers,
    body: bodyToText(body),
    ...(Object.keys(details).length > 0 ? { details } : {}),
  };
}

/**
 * Snapshot the active tab's (or the given tab's) request + its last response + the active
 * environment at the moment of capture. Returns plain objects (no store
 * references), safe to pass through promptBuilder -> redaction -> IPC.
 */
/**
 * The newest history entry for the same method and URL whose response is not
 * the one on screen now: what "what changed since last time?" compares with.
 */
function previousResponseFor(
  method: string,
  url: string,
  currentResponseId: string | undefined
): RawSnapshot['previousResponse'] {
  const history = useHistoryStore.getState().history;
  let best: (typeof history)[number] | undefined;
  for (const item of history) {
    const request = item.request as RequestLike;
    if (!item.response || item.response.id === currentResponseId) continue;
    if (
      request.url !== url ||
      (typeof request.method === 'string' ? request.method : '') !== method
    )
      continue;
    if (!best || item.timestamp > best.timestamp) best = item;
  }
  if (!best?.response) return undefined;
  return {
    status: best.response.status,
    headers: normalizeHeaders(best.response.headers),
    body: capBody(best.response.body ?? ''),
    capturedAt: best.timestamp,
  };
}

export function captureActive(
  tabId?: string,
  options: { withPreviousResponse?: boolean } = {}
): RawSnapshot {
  const reqState = useRequestStore.getState();
  const envState = useEnvironmentStore.getState();

  // `tabId` re-captures a specific (still open) tab — a Retry rebuilds the
  // original turn's context, not whichever request is active now.
  const activeTabId = tabId ?? reqState.activeTabId;
  if (!activeTabId) {
    return { contextRef: { kind: 'none', capturedAt: Date.now() } };
  }
  const tab = reqState.tabs.find((t) => t.id === activeTabId);
  if (!tab) {
    return { contextRef: { kind: 'none', capturedAt: Date.now() } };
  }

  const request: RequestLike = tab.request;
  const view = protocolView(request);
  const protocol = text(request.type) ?? 'http';
  const authType = text(request.auth?.type);
  const previousResponse =
    options.withPreviousResponse && typeof request.url === 'string'
      ? previousResponseFor(view.method, request.url, tab.response?.id)
      : undefined;
  let scopeValues: string[] | undefined;
  try {
    scopeValues = Object.values(buildActiveRequestVariableResolution(tab.id).values);
  } catch {
    scopeValues = undefined; // a scope that cannot be built leaves env-only scrubbing
  }

  const response = tab.response ?? undefined;

  const activeEnv = envState.activeEnvironmentId
    ? envState.environments.find((e) => e.id === envState.activeEnvironmentId)
    : undefined;
  const environment = activeEnv ? keyValuePairsToRecord(activeEnv.variables) : undefined;

  return {
    contextRef: {
      kind: response ? 'response' : 'request',
      tabId: tab.id,
      capturedAt: Date.now(),
    },
    request: {
      method: view.method,
      url: typeof request.url === 'string' ? request.url : '',
      headers: view.headers,
      body: capBody(view.body),
      protocol,
      ...(authType ? { authType } : {}),
      ...(view.details ? { details: view.details } : {}),
    },
    ...(response
      ? {
          response: {
            status: response.status,
            headers: normalizeHeaders(response.headers),
            body: capBody(response.body ?? ''),
          },
        }
      : {}),
    ...(environment ? { environment } : {}),
    ...(scopeValues && scopeValues.length > 0 ? { scopeValues } : {}),
    ...(previousResponse ? { previousResponse } : {}),
  };
}
