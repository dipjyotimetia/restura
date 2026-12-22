import { resolveAuthVariables } from '@shared/auth/resolve-variables';
import { isAbortError } from '@shared/protocol/abort-error';
import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { executeHttpProxyStreaming } from '@shared/protocol/http-proxy';
import {
  appendQueryPairs,
  authHeaderNames,
  collectQueryPairs,
} from '@shared/protocol/request-spec';
import { signAtWireAuthLabel } from '@shared/protocol/sign-at-wire-auth';
import { SseParser } from '@shared/protocol/sse-parser';
import {
  readSseErrorBody,
  SSE_RUN_DEFAULT_DURATION_MS,
  sseEventFilter,
  sseEventName,
} from '@shared/protocol/sse-run';
import { validateURL } from '@shared/protocol/url-validation';
import type { LoadedRequest } from '../collectionLoader';
import { createUndiciFetcher, guardedUndiciFetcher } from '../undiciFetcher';
import { resolveVarsDeep } from '../varResolver';
import { applyAuthHeaders, oauth2TokenOptions, resolveOAuth2Token } from './auth';
import { materializeExternalSecretsInAuth } from './external-secret-materializer';
import { failureLabel, sharedCoreFailure, thrownOutcome } from './failure';
import type { ExecuteOptions, ExecuteOutcome, StreamEvent } from './types';
import { preflightRefusal, refusedOutcome } from './variable-guard';

/**
 * Server-Sent Events executor. Connects to the SSE endpoint, captures events
 * for up to `sseDurationMs` (default 5s) or until `sseMaxEvents` is reached,
 * then closes the stream. Returns the captured events for the test script.
 *
 * The request goes through the shared `executeHttpProxyStreaming` pipeline
 * with an undici `Fetcher` — the same orchestrator the desktop SSE handler
 * uses — so the shared SSRF guard (every hop), request-header policy and
 * redirect follower (auth headers stripped on an origin change) apply. The
 * URL is also validated up front so a refused URL never resolves auth.
 */
export async function executeSse(
  item: LoadedRequest,
  opts: ExecuteOptions
): Promise<ExecuteOutcome> {
  if (item.type !== 'sse') {
    return refusedOutcome(`SSE executor received non-sse request: ${item.type}`);
  }
  // Literal mode (Arazzo receive steps), as on HTTP: `{{…}}` in step data is
  // data, never a variable or helper.
  const refused = opts.literal
    ? item.blocked
      ? refusedOutcome(item.blocked)
      : undefined
    : preflightRefusal(item, opts.vars);
  if (refused) return refused;
  const req = item.request;
  const resolve = opts.literal
    ? (text: string) => text
    : (text: string) => resolveVarsDeep(text, opts.vars);
  const url = withDefaultScheme(resolve(req.url));
  const validation = validateURL(url, {
    allowPrivateIPs: opts.allowPrivateIps === true,
    allowLocalhost: opts.allowLocalhost,
  });
  if (!validation.valid) {
    return { ...refusedOutcome(`Invalid URL: ${validation.error ?? 'unknown'}`), status: 400 };
  }

  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  for (const h of req.headers ?? []) {
    // `{{vars}}` in header names resolve too (as in the app).
    const key = h.enabled ? resolve(h.key) : '';
    if (key) headers[key] = resolve(h.value);
  }

  // Query rows keep their order, repeats and typed bytes (as the HTTP executor
  // does); `params` carries only what auth adds.
  const queryPairs = collectQueryPairs(
    (req.params ?? []).map((p) => ({ ...p, key: resolve(p.key) })),
    (p) => resolve(p.value)
  );
  const params: Record<string, string> = {};

  const durationMs = opts.sseDurationMs ?? SSE_RUN_DEFAULT_DURATION_MS;
  const maxEvents = opts.sseMaxEvents;
  const keepEvent = sseEventFilter(req.eventFilter);

  const controller = new AbortController();
  // A run-level cancel (Ctrl-C) ends the stream like the duration timer does.
  const onRunAbort = () => controller.abort();
  if (opts.signal?.aborted) controller.abort();
  else opts.signal?.addEventListener('abort', onRunAbort, { once: true });
  const start = Date.now();
  const events: StreamEvent[] = [];
  let bodyBytes = 0;
  let status = 0;
  let errorMessage: string | undefined;
  let responseHeaders: Record<string, string> | undefined;
  // True once the request is on the wire: an error before that is the auth
  // step's (a refusal or a token failure), after it with no status a transport one.
  let sent = false;

  // An event with no `event:` field is a "message" event (the SSE spec, and
  // the app's filter in `useSseStore.getFilteredLog`). Returns whether kept.
  const recordEvent = (ev: { event?: string; data: string }): boolean => {
    const name = sseEventName(ev.event);
    if (keepEvent && !keepEvent(name)) return false;
    const event = { event: name, data: ev.data, timestamp: Date.now() };
    if (!(opts.sseStreamOnly && opts.sseOnEvent)) events.push(event);
    opts.sseOnEvent?.(event);
    return true;
  };

  // Started once auth is ready: slow secret or token fetches are not stream time.
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    // Header-based auth (Bearer / Basic / API-key / OAuth2). Applied here so an
    // unresolvable secret-handle ref surfaces as a refused outcome below.
    // `{{vars}}` in every auth field resolve first (shared field map, same as
    // the HTTP executor and the app).
    const varResolvedAuth = req.auth ? resolveAuthVariables(req.auth, resolve) : req.auth;
    const externalMaterializedAuth = await materializeExternalSecretsInAuth(
      varResolvedAuth,
      opts.externalSecretResolver
    );
    const resolvedAuth = await resolveOAuth2Token(
      externalMaterializedAuth,
      oauth2TokenOptions(opts)
    );
    // Wire-signed and challenge auth has no SSE transport here: refuse rather
    // than stream unauthenticated and pass against a permissive endpoint.
    const unsupported = signAtWireAuthLabel(resolvedAuth?.type);
    if (unsupported) {
      return refusedOutcome(
        `${unsupported} auth can't be applied to SSE connections; the stream was not opened. Use Bearer, Basic, API key or OAuth 2.0 auth instead.`
      );
    }
    applyAuthHeaders(resolvedAuth, headers, params);
    // An API key sent in the query replaces same-named query rows.
    const finalUrl = appendQueryPairs(
      url,
      queryPairs.filter(([key]) => !Object.hasOwn(params, key))
    );
    timer = setTimeout(() => controller.abort(), durationMs);
    sent = true;
    const fetcher =
      opts.fetcher ??
      (opts.dispatcher
        ? createUndiciFetcher(opts.dispatcher)
        : guardedUndiciFetcher(opts.allowLocalhost, opts.allowPrivateIps === true));
    const authHeaders = authHeaderNames(resolvedAuth);
    const result = await executeHttpProxyStreaming(
      {
        method: 'GET',
        url: finalUrl,
        headers,
        params,
        // The duration timer bounds the whole stream, connect included (no
        // separate headers timeout, as before).
        timeout: 0,
        ...(authHeaders.length > 0 ? { redirectPolicy: { stripOnOriginChange: authHeaders } } : {}),
      },
      fetcher,
      {
        allowLocalhost: opts.allowLocalhost,
        allowPrivateIPs: opts.allowPrivateIps === true,
        signal: controller.signal,
      }
    );
    if (!result.ok) {
      // Our own duration timer fired before any response headers.
      if (controller.signal.aborted) {
        return {
          status: 0,
          passed: false,
          durationMs: Date.now() - start,
          bodyBytes: 0,
          errorMessage: `SSE upstream sent no response within ${durationMs}ms`,
          transportError: true,
        };
      }
      return {
        status: result.status === 400 ? 400 : 0,
        passed: false,
        durationMs: Date.now() - start,
        bodyBytes: 0,
        errorMessage: failureLabel(result.payload.error, Boolean(opts.proxy)),
        ...sharedCoreFailure(result.status, result.payload.error),
      };
    }
    const response = result.response;
    status = response.status;
    responseHeaders = response.headers;

    if (status < 200 || status >= 300) {
      // Bounded: the duration timer still runs, and an error answer can be an
      // event-stream that never ends (the catch below names the status then).
      const body = await readSseErrorBody(response.body);
      return {
        status,
        passed: false,
        durationMs: Date.now() - start,
        bodyBytes: body.bytes,
        responseHeaders,
        responseBody: body.text,
        errorMessage: `SSE upstream returned ${status}`,
      };
    }

    opts.sseOnOpen?.();
    const parser = new SseParser();
    for await (const chunk of response.body) {
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer);
      bodyBytes += bytes.byteLength;
      const parsed = parser.feed(bytes);
      for (const ev of parsed) {
        if (!recordEvent(ev)) continue;
        if (maxEvents !== undefined && events.length >= maxEvents) {
          controller.abort();
          break;
        }
      }
      if (maxEvents !== undefined && events.length >= maxEvents) break;
    }
    // No parser.flush(): per the WHATWG spec an event not ended by a blank line
    // when the stream closes is discarded (the app's reader does the same), and
    // dispatching it could also exceed --sse-events.
  } catch (err) {
    if (!sent) return thrownOutcome(err, Date.now() - start);
    // AbortError from our duration timer is expected — not a failure.
    // Only once the stream opened: an abort before any response headers means
    // the server never answered, which is a failure, not an empty 200 stream.
    if (!isAbortError(err)) {
      errorMessage = err instanceof Error ? err.message : String(err);
    } else if (status === 0) {
      errorMessage = `SSE upstream sent no response within ${durationMs}ms`;
    } else if (status < 200 || status >= 300) {
      // The window ended while a non-2xx answer's body was still arriving.
      errorMessage = `SSE upstream returned ${status}`;
    }
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onRunAbort);
  }

  const outcome: ExecuteOutcome = {
    status,
    passed: errorMessage === undefined,
    durationMs: Date.now() - start,
    bodyBytes,
    streamEvents: events,
  };
  if (responseHeaders) outcome.responseHeaders = responseHeaders;
  if (errorMessage) outcome.errorMessage = errorMessage;
  // No status: the upstream never answered (connect failure, no headers in time).
  if (errorMessage && status === 0) outcome.transportError = true;
  return outcome;
}
