/**
 * Reduce a stream of CDP (`chrome.debugger`) Network-domain events into the
 * normalized `CapturedExchange` model. Stateful but pure (no I/O): the extension
 * service worker feeds events in via `ingest`, fetches bodies lazily and injects
 * them via `attachResponseBody` / `attachRequestBody`, then reads `getExchanges`.
 */
import { classifyProtocol } from './protocol-classifier';
import { CAPTURE_LIMITS } from './schema';
import type { CapturedBody, CapturedExchange, CapturedFrame, CapturedHeader } from './types';

type Params = Record<string, unknown>;

function asParams(params: unknown): Params {
  return params && typeof params === 'object' ? (params as Params) : {};
}

function toHeaders(raw: unknown): CapturedHeader[] {
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw as Record<string, unknown>)
    .slice(0, CAPTURE_LIMITS.headers)
    .map(([name, value]) => ({
      name: name.slice(0, CAPTURE_LIMITS.headerName),
      value: String(value).slice(0, CAPTURE_LIMITS.headerValue),
    }));
}

/**
 * Credential headers Chrome leaves out of the main events and reports only in
 * the `…ExtraInfo` ones. The redactor turns them into references, so an export
 * shows that the request needs a cookie.
 */
const EXTRA_HEADERS = new Set(['cookie', 'authorization', 'set-cookie']);

function extraHeaders(raw: unknown): CapturedHeader[] {
  return toHeaders(raw).filter((h) => EXTRA_HEADERS.has(h.name.toLowerCase()));
}

function addMissing(headers: CapturedHeader[], extra: readonly CapturedHeader[]): void {
  for (const header of extra) {
    const lower = header.name.toLowerCase();
    if (!headers.some((h) => h.name.toLowerCase() === lower)) headers.push(header);
  }
}

/** Only requests that reach a server; `data:`, `blob:` and extension URLs never do. */
function isNetworkUrl(url: string): boolean {
  return /^(?:https?|wss?):/i.test(url);
}

/** Control characters that text doesn't contain (tab and line breaks are fine). */
function hasBinaryControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return true;
  }
  return false;
}

/**
 * Chrome hands over bytes as base64 whenever it doesn't know them to be text,
 * for example for a response without a content type. Keep text readable.
 */
export function bodyFromBase64(base64: string): CapturedBody {
  try {
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!hasBinaryControl(text)) return { text };
  } catch {
    /* not base64, or not UTF-8 */
  }
  return { base64 };
}

/**
 * The request body of a `requestWillBeSent` event. `postData` is lossy for bytes
 * that are not UTF-8, so those come from `postDataEntries` as base64.
 */
function toRequestBody(req: Params): CapturedBody | undefined {
  const entries = Array.isArray(req.postDataEntries) ? req.postDataEntries : [];
  const chunks = entries.flatMap((e) => {
    const { bytes } = asParams(e);
    return typeof bytes === 'string' ? [bytes] : [];
  });
  if (chunks.length > 0) {
    try {
      return bodyFromBase64(btoa(chunks.map((chunk) => atob(chunk)).join('')));
    } catch {
      /* malformed base64: fall back to postData */
    }
  }
  return typeof req.postData === 'string' ? { text: req.postData } : undefined;
}

/** A socket that never stops would otherwise be redacted in full on every save. */
export const MAX_FRAMES = 5000;

function pushFrame(ex: CapturedExchange, frame: CapturedFrame): void {
  ex.frames ??= [];
  ex.frames.push(frame);
  if (ex.frames.length > MAX_FRAMES) {
    ex.frames.shift();
    ex.framesTruncated = true;
  }
}

interface PendingExtra {
  request?: CapturedHeader[];
  response?: CapturedHeader[];
}

export class CdpNormalizer {
  // A Map preserves insertion order, so it doubles as the exchange ordering.
  private readonly byId = new Map<string, CapturedExchange>();

  /** Changes to each exchange, so a consumer can skip the ones it already processed. */
  private readonly revisions = new Map<string, number>();

  /** `…ExtraInfo` headers that arrived before the event they belong to. */
  private readonly pendingExtra = new Map<string, PendingExtra>();

  /** Request ids whose current hop already has its extra request headers. */
  private readonly hasRequestExtra = new Set<string>();

  // CDP timestamps are a monotonic clock with an arbitrary origin; wallTime is
  // epoch seconds. The first event carrying both lets us convert any monotonic
  // `timestamp` (e.g. WebSocket/SSE frames) to epoch ms, consistent with
  // `startedAt`. Null until anchored.
  private originOffsetMs: number | null = null;

  ingest(method: string, rawParams: unknown): void {
    const params = asParams(rawParams);
    const requestId = typeof params.requestId === 'string' ? params.requestId : undefined;
    this.anchorTime(params);
    if (!requestId) return;

    switch (method) {
      case 'Network.requestWillBeSent':
        this.onRequest(requestId, params);
        break;
      case 'Network.requestWillBeSentExtraInfo':
        this.onRequestExtra(requestId, params);
        break;
      case 'Network.responseReceived':
        this.onResponse(requestId, params);
        break;
      case 'Network.responseReceivedExtraInfo':
        this.onResponseExtra(requestId, params);
        break;
      case 'Network.loadingFailed':
        this.onFailed(requestId, params);
        break;
      case 'Network.webSocketCreated':
        this.onWebSocketCreated(requestId, params);
        break;
      case 'Network.webSocketWillSendHandshakeRequest':
        this.onWebSocketHandshake(requestId, params);
        break;
      case 'Network.webSocketHandshakeResponseReceived':
        this.onResponse(requestId, params);
        break;
      case 'Network.webSocketFrameSent':
        this.onFrame(requestId, params, 'sent');
        break;
      case 'Network.webSocketFrameReceived':
        this.onFrame(requestId, params, 'received');
        break;
      case 'Network.eventSourceMessageReceived':
        this.onSseMessage(requestId, params);
        break;
      default:
        return;
    }
    this.touch(requestId);
  }

  attachResponseBody(requestId: string, body: CapturedBody): void {
    const ex = this.byId.get(requestId);
    if (!ex?.response) return;
    ex.response.body = body;
    this.touch(requestId);
  }

  /** A body Chrome held back from the event (`hasPostData` without `postData`). */
  attachRequestBody(requestId: string, body: CapturedBody): void {
    const ex = this.byId.get(requestId);
    if (!ex || ex.request.body) return;
    ex.request.body = body;
    this.classify(ex);
    this.touch(requestId);
  }

  /** Whether this exchange is still tracked (it isn't after `clear`, or for a skipped URL). */
  has(requestId: string): boolean {
    return this.byId.has(requestId);
  }

  /**
   * Re-seed exchanges from a previously-persisted session so capture can resume
   * after an MV3 service-worker restart. Existing ids are not overwritten.
   */
  seed(exchanges: CapturedExchange[]): void {
    for (const ex of exchanges) {
      if (!this.byId.has(ex.id)) this.byId.set(ex.id, structuredClone(ex));
    }
  }

  /** Forget the exchanges; the clock anchor stays, so later frames keep real times. */
  clear(): void {
    this.byId.clear();
    this.revisions.clear();
    this.pendingExtra.clear();
    this.hasRequestExtra.clear();
  }

  getExchanges(): CapturedExchange[] {
    return [...this.byId.values()];
  }

  /** Grows with every change to the exchange. */
  revisionOf(id: string): number {
    return this.revisions.get(id) ?? 0;
  }

  private touch(id: string): void {
    if (this.byId.has(id)) this.revisions.set(id, this.revisionOf(id) + 1);
  }

  /** Capture the monotonic→epoch offset from the first event carrying both. */
  private anchorTime(params: Params): void {
    if (this.originOffsetMs !== null) return;
    const { wallTime, timestamp } = params;
    if (typeof wallTime === 'number' && typeof timestamp === 'number') {
      this.originOffsetMs = wallTime * 1000 - timestamp * 1000;
    }
  }

  /** Convert a CDP monotonic `timestamp` (seconds) to epoch ms when anchored. */
  private toEpochMs(timestamp: unknown): number {
    if (typeof timestamp !== 'number') return 0;
    return this.originOffsetMs !== null ? timestamp * 1000 + this.originOffsetMs : timestamp * 1000;
  }

  private ensure(id: string, seed: () => CapturedExchange): CapturedExchange {
    let ex = this.byId.get(id);
    if (!ex) {
      ex = seed();
      this.byId.set(id, ex);
    }
    return ex;
  }

  private classify(ex: CapturedExchange): void {
    const bodyText = ex.request.body?.text;
    const { protocol, graphql } = classifyProtocol({
      url: ex.url,
      requestHeaders: ex.request.headers,
      ...(bodyText !== undefined ? { requestBodyText: bodyText } : {}),
    });
    ex.protocol = protocol;
    if (graphql) ex.graphql = graphql;
  }

  private onRequest(requestId: string, params: Params): void {
    const req = asParams(params.request);
    const url = typeof req.url === 'string' ? req.url.slice(0, CAPTURE_LIMITS.url) : '';
    if (params.redirectResponse) this.settleRedirect(requestId, params.redirectResponse);
    if (!isNetworkUrl(url)) return;
    const method = typeof req.method === 'string' ? req.method : '';
    const body = toRequestBody(req);
    // Seed only the fields preserved when the event repeats (id, start time);
    // the request-derived fields are assigned once below as the single source.
    const ex = this.ensure(requestId, () => ({
      id: requestId,
      protocol: 'rest',
      method: 'GET',
      url,
      startedAt: typeof params.wallTime === 'number' ? params.wallTime * 1000 : 0,
      request: { headers: [] },
    }));
    ex.method = method.slice(0, CAPTURE_LIMITS.method) || 'GET';
    ex.url = url;
    ex.request.headers = toHeaders(req.headers);
    if (typeof params.type === 'string' && params.type !== '') {
      ex.resourceType = params.type.toLowerCase().slice(0, CAPTURE_LIMITS.resourceType);
    }
    if (body) ex.request.body = body;
    this.classify(ex);
    const pending = this.takePending(requestId, 'request');
    if (pending) this.applyRequestExtra(requestId, ex, pending);
  }

  /**
   * Chrome reports every hop of a redirect under one requestId. Move the hop
   * that answered with the redirect to an id of its own, so a `POST /login` is
   * not replaced by the page it leads to (which would also inherit its body).
   */
  private settleRedirect(requestId: string, rawResponse: unknown): void {
    const hop = this.byId.get(requestId);
    if (!hop) return;
    this.onResponse(requestId, { response: rawResponse });
    let n = 1;
    while (this.byId.has(`${requestId}:redirect-${n}`)) n++;
    const id = `${requestId}:redirect-${n}`;
    this.byId.delete(requestId);
    this.hasRequestExtra.delete(requestId);
    this.byId.set(id, { ...hop, id });
    this.touch(id);
  }

  /**
   * Chrome doesn't order the ExtraInfo events against the main ones. Headers
   * that arrive first (no exchange yet, or this hop already has its own, so they
   * are the next redirect hop's) wait for their event.
   */
  private onRequestExtra(requestId: string, params: Params): void {
    const headers = extraHeaders(params.headers);
    const ex = this.byId.get(requestId);
    if (ex && !this.hasRequestExtra.has(requestId)) this.applyRequestExtra(requestId, ex, headers);
    else this.addPending(requestId, { request: headers });
  }

  private applyRequestExtra(id: string, ex: CapturedExchange, headers: CapturedHeader[]): void {
    this.hasRequestExtra.add(id);
    addMissing(ex.request.headers, headers);
  }

  private onResponseExtra(requestId: string, params: Params): void {
    const headers = extraHeaders(params.headers);
    if (headers.length === 0) return;
    const response = this.byId.get(requestId)?.response;
    if (response) addMissing(response.headers, headers);
    else this.addPending(requestId, { response: headers });
  }

  private addPending(requestId: string, extra: PendingExtra): void {
    // Extra headers of a request that is never reported would pile up.
    if (this.pendingExtra.size >= 500 && !this.pendingExtra.has(requestId)) {
      const [oldest] = this.pendingExtra.keys();
      if (oldest !== undefined) this.pendingExtra.delete(oldest);
    }
    this.pendingExtra.set(requestId, { ...this.pendingExtra.get(requestId), ...extra });
  }

  private takePending(requestId: string, side: keyof PendingExtra): CapturedHeader[] | undefined {
    const pending = this.pendingExtra.get(requestId);
    const headers = pending?.[side];
    if (!pending || !headers) return undefined;
    delete pending[side];
    if (!pending.request && !pending.response) this.pendingExtra.delete(requestId);
    return headers;
  }

  private onWebSocketHandshake(requestId: string, params: Params): void {
    const ex = this.byId.get(requestId);
    if (!ex) return;
    if (typeof params.wallTime === 'number') ex.startedAt = params.wallTime * 1000;
    const headers = asParams(params.request).headers;
    if (headers) ex.request.headers = toHeaders(headers);
  }

  private onResponse(requestId: string, params: Params): void {
    const ex = this.byId.get(requestId);
    if (!ex) return;
    const res = asParams(params.response);
    const headers = toHeaders(res.headers);
    const contentType = headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
    const pending = this.takePending(requestId, 'response');
    if (pending) addMissing(headers, pending);
    const { status, statusText } = res;
    ex.response = {
      status: typeof status === 'number' && status >= 0 && status <= 999 ? Math.trunc(status) : 0,
      ...(typeof statusText === 'string'
        ? { statusText: statusText.slice(0, CAPTURE_LIMITS.statusText) }
        : {}),
      headers,
    };
    if (contentType.toLowerCase().includes('text/event-stream') && ex.protocol === 'rest') {
      ex.protocol = 'sse';
    }
  }

  private onFailed(requestId: string, params: Params): void {
    const ex = this.byId.get(requestId);
    // A stream the page closed also "fails"; it did get its response.
    if (!ex || ex.response) return;
    const reason = params.blockedReason ?? params.errorText;
    ex.error = (typeof reason === 'string' && reason ? reason : 'failed').slice(
      0,
      CAPTURE_LIMITS.error
    );
  }

  private onWebSocketCreated(requestId: string, params: Params): void {
    const url = typeof params.url === 'string' ? params.url.slice(0, CAPTURE_LIMITS.url) : '';
    this.ensure(requestId, () => ({
      id: requestId,
      protocol: 'websocket',
      method: 'GET',
      url,
      startedAt: 0,
      request: { headers: [] },
      frames: [],
      resourceType: 'websocket',
    }));
  }

  private onFrame(requestId: string, params: Params, direction: CapturedFrame['direction']): void {
    const ex = this.byId.get(requestId);
    if (!ex) return;
    const response = asParams(params.response);
    const data = typeof response.payloadData === 'string' ? response.payloadData : '';
    const opcode = typeof response.opcode === 'number' ? response.opcode : undefined;
    pushFrame(ex, {
      direction,
      ...(opcode !== undefined ? { opcode } : {}),
      // CDP sends the payload of every frame that isn't text (opcode 1) as base64.
      payload: opcode === undefined || opcode === 1 ? { text: data } : { base64: data },
      at: this.toEpochMs(params.timestamp),
    });
  }

  private onSseMessage(requestId: string, params: Params): void {
    const ex = this.byId.get(requestId);
    if (!ex) return;
    if (ex.protocol === 'rest') ex.protocol = 'sse';
    pushFrame(ex, {
      direction: 'received',
      payload: { text: typeof params.data === 'string' ? params.data : '' },
      at: this.toEpochMs(params.timestamp),
    });
  }
}
