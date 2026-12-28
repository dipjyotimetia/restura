/**
 * SSE (Server-Sent Events) protocol module.
 *
 * Two surfaces:
 *
 *  1. `runRequest` — a bounded run (#899): captures events for a fixed
 *     window or event count, with pre-request / test scripts, for the
 *     collection runner and the SSE tab's Run button (`lib/sseRunRequest.ts`).
 *     The interactive stream still drives sseManager directly because the
 *     renderer wants events to land in the SSE store for the UI to consume.
 *
 *  2. `startStream` — opens a proxied stream + SseStreamReader pipeline and
 *     returns an async-iterable handle. Used by the DAG executor's
 *     `sseSubscribe` node. Does NOT touch useSseStore — the executor
 *     owns event accumulation and the in-canvas Run Monitor renders
 *     the live state independently.
 *
 * The two paths intentionally don't share sseManager's store-coupled
 * connection bookkeeping (webConnections/electronConnections, reconnect,
 * useSseStore writes). They do share the desktop stream session
 * (`@/lib/shared/streaming/streamSession`), and both end up wrapping the same
 * shared parser and routing through `executeProxiedStreamingRequest` (web)
 * / the same `sse:connect` IPC channel (desktop) so the SSRF/header/auth
 * pipeline applies uniformly either way.
 */
import { withStreamScheme } from '@shared/protocol/default-scheme';
import { authHeaderNames, withConnectionQuery } from '@shared/protocol/request-spec';
import { readSseErrorBody } from '@shared/protocol/sse-run';
import { type ParsedSseEvent, SseStreamReader } from '@shared/protocol/sse-stream-reader';
import { v4 as uuidv4 } from 'uuid';
import { buildAuthCredential } from '@/features/auth/lib/buildAuthCredential';
import { shouldRefreshOAuth2 } from '@/features/auth/lib/loginSessions';
import type { ProtocolModule, ProtocolStreamHandle } from '@/features/registry/types';
import { refreshStreamAuth } from '@/lib/shared/connectLogin';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import { createSseDesktopAdapter } from '@/lib/shared/streaming/desktopStreamAdapter';
import {
  createStreamSequence,
  openStreamSession,
  type StreamConnectResult,
} from '@/lib/shared/streaming/streamSession';
import { executeProxiedStreamingRequest } from '@/lib/shared/transport';
import type { AuthConfig, SseRequest } from '@/types';
import { sseUnsupportedAuthError } from './lib/sseAuth';
import { buildSseStreamSpec } from './lib/sseManager';
import { runSseRequest, type SseRunStreamHandle } from './lib/sseRunRequest';
import { sseProtocolMeta } from './protocolMeta';

function flattenHeaders(
  req: SseRequest,
  authHeaders: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = { Accept: 'text/event-stream' };
  for (const h of req.headers) {
    if (h.enabled !== false && h.key) out[h.key] = h.value;
  }
  // Header-based auth (basic/bearer/api-key/oauth2). Sign-at-wire types no-op.
  Object.assign(out, authHeaders);
  return out;
}

/** An opened SSE answer; `httpError` is set for a non-2xx one. */
type OpenedSse = SseRunStreamHandle & { httpError?: string };

/** A non-2xx answer: its status and (bounded) body, and no events. */
function httpAnswerHandle(
  status: number,
  statusText: string,
  httpError: string,
  body?: string
): OpenedSse {
  return {
    status,
    statusText,
    httpError,
    ...(body !== undefined ? { body } : {}),
    events: (async function* () {})(),
    close: async () => undefined,
  };
}

/**
 * Open a streaming connection to the request's URL and return an
 * async-iterable handle with the upstream's real status. Honours `ctx.signal`
 * — abort closes the underlying stream and ends the iterator. A non-2xx
 * answer does not throw: it comes back with its status (and, with
 * `readErrorBody`, its bounded body) so a bounded run's script sees it.
 * `storedAuth` is the request's auth before a run filled its `{{vars}}` in.
 */
async function openSseStream(
  request: unknown,
  ctx: { signal: AbortSignal },
  readErrorBody: boolean,
  storedAuth?: AuthConfig
): Promise<OpenedSse> {
  if (
    request === null ||
    typeof request !== 'object' ||
    (request as { type?: unknown }).type !== 'sse'
  ) {
    const t = (request as { type?: unknown })?.type;
    throw new Error(`SSE startStream cannot run ${typeof t === 'string' ? t : 'unknown'} request`);
  }
  const sseReq = request as SseRequest;
  if (!sseReq.url.trim()) {
    throw new Error('SSE request has no URL');
  }

  // Header-based auth (basic/bearer/api-key/oauth2); sign-at-wire types are refused.
  const unsupported = sseUnsupportedAuthError(sseReq.auth);
  if (unsupported) throw new Error(unsupported);
  let { auth } = sseReq;
  // Asked first: a login that needs nothing must not cost the capture window a tick.
  if (auth && shouldRefreshOAuth2(auth)) {
    auth = await refreshStreamAuth(auth, {
      requestId: sseReq.id,
      storedAuth: storedAuth ?? sseReq.auth,
      signal: ctx.signal,
    });
  }
  const credential = buildAuthCredential(auth);
  // Same rule as a live connect (`resolveSseConnect`): never connect without it.
  if (credential.requiresMainSideApply) {
    throw new Error(
      'This auth uses a keychain-stored or external secret, which SSE connections cannot apply yet. Enter the credential inline, or set auth on this request.'
    );
  }
  const url = withConnectionQuery(
    withStreamScheme(sseReq.url),
    sseReq.params
      .filter((row) => row.enabled !== false && row.key)
      .map((row) => [row.key, row.value] as const),
    credential.params
  );
  const headers = flattenHeaders(sseReq, credential.headers);
  const authHeaders = authHeaderNames(sseReq.auth);

  // Desktop: `executeProxiedStreamingRequest` deliberately throws for
  // Electron (streaming HTTP has no generic IPC channel — see its
  // doc-comment), so the `sseSubscribe` workflow node would fail on every
  // run in the packaged app. Route through the same `sse:connect` IPC
  // channel + SSRF-guarded main-process fetch the interactive SSE client
  // uses (`sseManager.connectViaElectron`), just without touching
  // `useSseStore` — the executor owns event accumulation here.
  if (isElectron()) {
    return sseStartStreamElectron(url, headers, authHeaders, ctx);
  }

  // Each call gets its own AbortController. The caller's signal feeds
  // ours; `close()` aborts ours too. Either fully terminates the
  // fetch reader.
  const ourCtrl = new AbortController();
  const linkAbort = () => ourCtrl.abort();
  if (ctx.signal.aborted) ourCtrl.abort();
  else ctx.signal.addEventListener('abort', linkAbort, { once: true });

  const response = await executeProxiedStreamingRequest(
    buildSseStreamSpec(url, headers, authHeaders),
    { signal: ourCtrl.signal }
  );

  if (!response.ok) {
    let body: string | undefined;
    if (readErrorBody) {
      // Bounded; the caller's window (via the signal) cuts a body that never ends.
      body = await readSseErrorBody(response.body).then(
        (read) => read.text,
        () => undefined
      );
    }
    ourCtrl.abort();
    ctx.signal.removeEventListener('abort', linkAbort);
    return httpAnswerHandle(
      response.status,
      response.statusText,
      `SSE HTTP ${response.status} ${response.statusText}`,
      body
    );
  }
  return {
    status: response.status,
    statusText: response.statusText,
    ...readSseBody(response, ourCtrl, () => ctx.signal.removeEventListener('abort', linkAbort)),
  };
}

/**
 * The `startStream` the DAG executor's `sseSubscribe` node uses. The iterator's
 * value shape is `ParsedSseEvent`; the executor narrows via
 * `event as ParsedSseEvent` since `ProtocolStreamHandle.events` is typed as
 * `AsyncIterable<unknown>` (protocols differ in event shape). A non-2xx
 * answer fails the node.
 */
async function sseStartStream(
  request: unknown,
  ctx: { signal: AbortSignal }
): Promise<ProtocolStreamHandle> {
  const opened = await openSseStream(request, ctx, false);
  if (opened.httpError !== undefined) throw new Error(opened.httpError);
  return { events: opened.events, close: opened.close };
}

/** Parse a 2xx answer's body into events, in the background. */
function readSseBody(
  response: Response,
  ourCtrl: AbortController,
  unlink: () => void
): ProtocolStreamHandle {
  if (!response.body) {
    ourCtrl.abort();
    unlink();
    // 204 and 205 never have one: an answer without events, as in the CLI.
    if (response.status === 204 || response.status === 205) {
      return { events: (async function* () {})(), close: async () => undefined };
    }
    throw new Error('SSE response has no body');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseStreamReader();
  const sequence = createStreamSequence<ParsedSseEvent>();
  const onEvent = (e: ParsedSseEvent) => sequence.push(e);

  // Drain the reader in the background — fills the sequence as events arrive.
  // EOF / abort end it; a read error fails it (as the desktop path and the
  // CLI do), unless we closed the stream ourselves. Either wakes any waiter.
  const drain = (async () => {
    try {
      while (true) {
        if (ourCtrl.signal.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;
        parser.feed(decoder.decode(value, { stream: true }), onEvent);
      }
      parser.feed(decoder.decode(), onEvent);
    } catch (err) {
      if (!ourCtrl.signal.aborted) {
        sequence.fail(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      sequence.end();
    }
  })();

  return {
    events: sequence.iterate(async () => {
      // The consumer broke out of the loop (executor's completion policy
      // matched, ctx.signal fired, etc.). Make sure the reader is gone.
      if (!sequence.ended) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        ourCtrl.abort();
      }
    }),
    close: async () => {
      if (sequence.ended) return;
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      ourCtrl.abort();
      unlink();
      // Wait for the drain loop to settle so we don't leak the reader.
      await drain;
    },
  };
}

/**
 * Electron path for `sseStartStream`. Mirrors the queue+waiter
 * async-iterable shape of the web path above, but sources events from the
 * `sse:connect` IPC channel (electron/main/handlers/sse-handler.ts) —
 * the same SSRF-guarded, DNS-pinned main-process fetch the interactive
 * SSE client uses — instead of a renderer-side `fetch`. Each call mints
 * its own `connectionId` so concurrent sseSubscribe nodes (e.g. inside a
 * forEach) and any open interactive SSE tab never collide, and doesn't
 * touch `useSseStore`.
 */
async function sseStartStreamElectron(
  url: string,
  headers: Record<string, string>,
  authHeaders: string[],
  ctx: { signal: AbortSignal }
): Promise<OpenedSse> {
  // Destructured up front rather than closing over `ctx` itself: the
  // executor's actual runtime `ctx` also carries `variables` (this
  // function's declared type just doesn't need it) — capturing only the
  // signal lets that map be GC'd once the caller's frame is done instead
  // of staying reachable for this stream's whole lifetime.
  const { signal } = ctx;

  const api = getElectronAPI();
  if (!api?.sse) {
    throw new Error('Electron SSE API is not available in this context.');
  }
  const connectionId = `flow-sse-${uuidv4()}`;

  const sequence = createStreamSequence<ParsedSseEvent>();
  const session = openStreamSession(
    createSseDesktopAdapter(api.sse, {
      connectionId,
      url,
      headers,
      ...(authHeaders.length > 0 ? { stripOnOriginChange: authHeaders } : {}),
    }),
    {
      signal,
      listeners: {
        event: (payload) => sequence.push(payload as ParsedSseEvent),
        error: (payload) => {
          const err = payload as { message?: string };
          sequence.fail(new Error(err?.message ?? 'SSE stream error'));
        },
        close: () => sequence.end(),
      },
    }
  );

  let answer: { status?: number; statusText?: string } = {};
  if (signal.aborted) {
    // Never opened: a handle whose events end at once. Connecting now would
    // leave a main-process stream nothing can close — the one disconnect has
    // already been sent.
    session.dispose();
    sequence.end();
  } else {
    let connectResult: StreamConnectResult;
    try {
      connectResult = await session.connect();
    } catch (err) {
      session.dispose();
      throw err;
    }
    if (!connectResult.success) {
      session.dispose();
      const error = connectResult.error || 'SSE connect failed';
      // Main got an HTTP answer (non-2xx): a server answer, not a transport failure.
      if (typeof connectResult.status === 'number') {
        return httpAnswerHandle(
          connectResult.status,
          connectResult.statusText ?? '',
          error,
          connectResult.body
        );
      }
      throw new Error(error);
    }
    answer = {
      ...(connectResult.status !== undefined ? { status: connectResult.status } : {}),
      ...(connectResult.statusText !== undefined ? { statusText: connectResult.statusText } : {}),
    };
  }

  return {
    ...answer,
    events: sequence.iterate(session.close),
    close: async () => session.close(),
  };
}

export const sseProtocol: ProtocolModule = {
  ...sseProtocolMeta,
  runRequest: (request, ctx) =>
    runSseRequest(request, ctx, (r, c) => openSseStream(r, c, true, request.auth)),
  startStream: sseStartStream,
};
