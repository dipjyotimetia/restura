import { executeHttpProxyStreaming } from '@shared/protocol/http-proxy';
import { RedirectPolicyError } from '@shared/protocol/redirect-follower';
import { isReconnectableSseResponse } from '@shared/protocol/sse-parser';
import { readSseErrorBody, sseRefusalMessage, watchForPlainAnswer } from '@shared/protocol/sse-run';
import { withoutProxyWording } from '@shared/protocol/transport-failure';
import type { Fetcher } from '@shared/protocol/types';
import { createLogger } from '@shared/runtime/logger';
import { ipcMain } from 'electron';
import { EVENT_PREFIX, IPC } from '../../shared/channels';
import type { SseClosePayload, SseConnectResult } from '../../types/api/protocols';
import { createKeyedRateLimiter, STREAM_CONNECTS_PER_MINUTE } from '../ipc/ipc-rate-limiter';
import {
  assertTrustedSender,
  createValidatedEventHandler,
  SseConnectSchema,
  SseDisconnectSchema,
  validateIpcInput,
} from '../ipc/ipc-validators';
import { StreamRegistry } from '../ipc/stream-registry';
import { getExecutionPolicy } from '../security/execution-policy';
import {
  createClosablePolicyPinnedFetch,
  type PolicyTransportConfig,
  resolvePolicyAddress,
  resolvePolicyTransport,
} from '../security/policy-transport';
import type { ClosablePinnedFetch, SafeAddress } from '../security/safe-connect';
import {
  materializeStreamingAuth,
  needsWsHandshakeMaterialization,
  type SecretRedactor,
  SSE_REQUEST_TRANSPORT,
} from '../security/ws-handshake-auth';
import { makeFetchFetcher } from './fetch-fetcher';
import { type ParsedSseEvent, SseParser } from './sse-parser';

const log = createLogger('sse');

export const sseRateLimiter = createKeyedRateLimiter(STREAM_CONNECTS_PER_MINUTE, 60_000);
const MAX_CONCURRENT_SSE_CONNECTIONS = 50;
/**
 * Longest wait for a non-2xx answer's body before the connect result returns
 * with what arrived: an error answer can be an event-stream that never ends.
 */
const SSE_ERROR_BODY_TIMEOUT_MS = 5000;

/** Apply acknowledged desktop defaults before establishing an SSE stream. */
export function resolveSseExecutionPolicy<T extends PolicyTransportConfig>(config: T) {
  return resolvePolicyTransport(config);
}

interface ActiveSse {
  connectionId: string;
  url: string;
  /**
   * Aborts the upstream request for the stream's whole lifetime (chained into
   * the shared proxy's controller) — disconnect / renderer destroy / teardown.
   */
  abortController: AbortController;
  webContentsId: number;
  createdAt: number;
  /** Set to true when the renderer explicitly disconnects, to suppress the "stream closed" event */
  explicitlyClosed: boolean;
  /** Scrubs main-resolved credentials (graphql-sse, #882) from events and logs. */
  redact: SecretRedactor;
}

// Shared connection bookkeeping (map + same-id replace + renderer-destroyed
// cleanup + per-connection event emit + disposeAll). dispose() encapsulates the
// SSE-specific teardown: flag the connection as explicitly closed (so the read
// loop suppresses the trailing error/close events) and abort the fetch.
interface SseClaimFields {
  /**
   * Present only for connects resolving opaque credentials main-side
   * (graphql-sse, #878/#882): aborted when the claim is cancelled
   * (sse:disconnect, renderer destroyed, teardown).
   */
  abort?: AbortController;
}

const connections = new StreamRegistry<ActiveSse, SseClaimFields>({
  prefixes: EVENT_PREFIX.sse,
  dispose: (e) => {
    e.explicitlyClosed = true;
    e.abortController.abort();
  },
  disposeClaim: (claim) => claim.abort?.abort(),
});

/**
 * One DNS-pinned connection per request the shared streaming core issues.
 * Requests to the pre-flight origin dial the address already validated for it;
 * a redirect hop to another origin gets that origin's transport policy
 * (per-host TLS material, proxy check) and is re-resolved through the DNS guard
 * and re-pinned before dialling. `redirect: 'manual'` keeps the shared follower
 * in charge of redirect policy and per-hop URL validation (Worker parity).
 */
function createSseHopTransport(
  config: PolicyTransportConfig,
  policyConfig: PolicyTransportConfig,
  pinned: SafeAddress | undefined
): { fetcher: Fetcher; close: () => void } {
  // One pinned fetch (one undici Agent) per origin: same-origin hops and
  // every request of the stream reuse it instead of allocating a pool per hop.
  // `close` releases every Agent once the stream ends, fails or is aborted.
  const byOrigin = new Map<string, Fetcher>();
  const pools: ClosablePinnedFetch[] = [];
  const fetcherFor = (policy: PolicyTransportConfig, address: SafeAddress | undefined): Fetcher => {
    const pool = createClosablePolicyPinnedFetch(policy, address);
    pools.push(pool);
    return makeFetchFetcher({ redirect: 'manual', fetchImpl: pool.fetch });
  };
  byOrigin.set(new URL(policyConfig.url).origin, fetcherFor(policyConfig, pinned));
  return {
    fetcher: async (req) => {
      const origin = new URL(req.url).origin;
      let fetcher = byOrigin.get(origin);
      if (!fetcher) {
        const hopPolicy = resolveSseExecutionPolicy({ ...config, url: req.url });
        const hopAddress = await resolvePolicyAddress(hopPolicy, {
          ...getExecutionPolicy().security,
        });
        fetcher = fetcherFor(hopPolicy, hopAddress);
        byOrigin.set(origin, fetcher);
      }
      return fetcher(req);
    },
    close: () => {
      for (const pool of pools.splice(0)) pool.close().catch(() => {});
    },
  };
}

function redactSseEvent(e: ParsedSseEvent, redact: SecretRedactor): ParsedSseEvent {
  // Every string field (data, event, lastEventId, …) — not a fixed list, so a
  // parser field added later can't become an unredacted side channel.
  const out = { ...e } as ParsedSseEvent & Record<string, unknown>;
  for (const [key, value] of Object.entries(out)) {
    if (typeof value === 'string') out[key] = redact(value);
  }
  return out;
}

/** Release an unread upstream body (non-2xx / stale-claim early returns). */
function discardBody(body: ReadableStream<Uint8Array> | null | undefined): void {
  body?.cancel().catch(() => {});
}

/** undici's whole message for a stream that broke off is "terminated". */
function streamFailure(err: unknown): string {
  if (!(err instanceof Error)) return 'Stream read error';
  return err.message === 'terminated'
    ? 'The connection broke off before the server ended the stream'
    : err.message;
}

async function readStream(
  entry: ActiveSse,
  body: ReadableStream<Uint8Array> | null,
  reconnectable: boolean,
  plain: ReturnType<typeof watchForPlainAnswer>
): Promise<void> {
  const { connectionId, webContentsId } = entry;
  if (!body) {
    if (connections.get(connectionId, webContentsId) === entry) {
      connections.emit(connectionId, webContentsId, 'error', { message: 'No response body' });
      connections.emitAndRemove(connectionId, webContentsId, 'close', {
        reason: 'no body',
        ...(reconnectable ? {} : { fatal: true }),
      } satisfies SseClosePayload);
    }
    return;
  }

  const decoder = new TextDecoder();
  const parser = new SseParser();
  const reader = body.getReader();

  let events = 0;
  const onEvent = (e: ParsedSseEvent) => {
    events += 1;
    if (connections.get(connectionId, webContentsId) !== entry) return;
    // A server reflecting a main-resolved credential back (graphql-sse, #882)
    // must not hand it to the renderer. Identity for plain SSE.
    connections.emit(connectionId, webContentsId, 'event', redactSseEvent(e, entry.redact));
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      plain.feed(text);
      parser.feed(text, onEvent);
    }
    parser.feed(decoder.decode(), onEvent);
    const message = plain.message(events);
    if (message !== undefined && !entry.explicitlyClosed) {
      connections.emit(connectionId, webContentsId, 'error', { message: entry.redact(message) });
    }
  } catch (err) {
    if (!entry.explicitlyClosed) {
      const message = entry.redact(streamFailure(err));
      log.warn('stream read error', { connectionId: entry.connectionId, error: message });
      connections.emit(connectionId, webContentsId, 'error', { message });
    }
  } finally {
    // Releasing the reader lets the underlying socket be closed promptly instead
    // of waiting for GC — important under the per-connection cap.
    try {
      await reader.cancel();
    } catch {
      /* already done */
    }
    const stillCurrent = connections.get(connectionId, webContentsId) === entry;
    if (stillCurrent && !entry.explicitlyClosed) {
      const lastEventId = parser.getLastEventId();
      const retry = parser.getReconnectionTime();
      connections.emitAndRemove(connectionId, webContentsId, 'close', {
        reason: 'stream ended',
        ...(reconnectable ? {} : { fatal: true }),
        ...(lastEventId !== undefined ? { lastEventId: entry.redact(lastEventId) } : {}),
        ...(retry !== undefined ? { retry } : {}),
      } satisfies SseClosePayload);
    } else if (stillCurrent) {
      connections.remove(connectionId, webContentsId);
    }
  }
}

export function registerSseHandlerIPC(): void {
  // sse:connect is registered manually so we can capture event.sender.id for targeted IPC.
  ipcMain.handle(IPC.sse.connect, async (event, rawConfig: unknown) => {
    assertTrustedSender(IPC.sse.connect, event);
    const validated = validateIpcInput(SseConnectSchema, rawConfig, IPC.sse.connect);
    const { connectionId } = validated;
    const webContentsId = event.sender.id;
    // graphql-sse (#878/#882) may carry SecretRef-handle auth / SecretRef-backed
    // {{vars}} that only main can resolve (ADR-0007).
    const materialize = needsWsHandshakeMaterialization(validated);
    let config = validated;

    let policyConfig: ReturnType<typeof resolveSseExecutionPolicy>;
    try {
      policyConfig = resolveSseExecutionPolicy(config);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Connection policy rejected',
      };
    }

    if (!sseRateLimiter.check(webContentsId)) {
      return { success: false, error: 'Rate limit exceeded. Please wait before connecting.' };
    }
    if (connections.size() + connections.pendingCount() >= MAX_CONCURRENT_SSE_CONNECTIONS) {
      return { success: false, error: 'Too many open connections.' };
    }

    // Reserve this renderer's id synchronously before DNS or transport
    // construction. Another renderer may independently use the same external id.
    const claim = connections.reserveClaim(
      connectionId,
      event.sender,
      materialize ? { abort: new AbortController() } : {}
    );
    if (!claim) return { success: false, error: 'Not connected' };

    let claimedEntry: ActiveSse | undefined;
    // Released in `finally` unless the background read loop takes it over.
    let transport: ReturnType<typeof createSseHopTransport> | undefined;
    let transportHandedOff = false;
    // Scrubs resolved plaintext from replies, events and logs for this connect.
    let redact: SecretRedactor = (text) => text;
    try {
      if (materialize) {
        // After the rate / capacity gates, before the SSRF check (which must
        // see the final URL); cancelled via the claim's signal.
        try {
          const materialized = await materializeStreamingAuth(
            {
              url: validated.url,
              headers: validated.headers,
              auth: validated.auth,
              secretVariables: validated.secretVariables,
            },
            SSE_REQUEST_TRANSPORT,
            claim.abort?.signal
          );
          config = { ...validated, url: materialized.url, headers: materialized.headers };
          redact = materialized.redact;
        } catch (err) {
          if (!connections.isClaimLive(claim)) {
            return { success: false, error: 'Not connected' };
          }
          // Materializer errors are plaintext-free by construction.
          return {
            success: false,
            error: `SSE auth setup failed: ${err instanceof Error ? err.message : 'unknown error'}`,
          };
        }
        if (!connections.isClaimLive(claim)) return { success: false, error: 'Not connected' };
        try {
          policyConfig = resolveSseExecutionPolicy(config);
        } catch (err) {
          return {
            success: false,
            error: redact(err instanceof Error ? err.message : 'Connection policy rejected'),
          };
        }
      }

      // Resolve + validate once, then PIN the connection to that IP (closes the
      // DNS-rebind window a pre-flight-only check leaves open). createPinnedFetch
      // keeps SNI + Host header on the original hostname for TLS correctness.
      let pinned: SafeAddress | undefined;
      try {
        pinned = await resolvePolicyAddress(policyConfig, { ...getExecutionPolicy().security });
      } catch (err) {
        return {
          success: false,
          error: redact(err instanceof Error ? err.message : 'URL rejected by SSRF policy'),
        };
      }

      // Renderer destruction/module teardown may invalidate the reservation
      // while DNS is pending. Never construct a transport for a stale claim.
      if (!connections.isClaimLive(claim)) {
        return { success: false, error: 'Not connected' };
      }

      // The connect/headers phase is bounded by the proxy's own `spec.timeout`.
      const abortController = new AbortController();

      const entry: ActiveSse = {
        connectionId,
        url: config.url,
        abortController,
        webContentsId,
        createdAt: Date.now(),
        explicitlyClosed: false,
        redact,
      };

      // Commit only the exact live reservation. A reconnect may replace only
      // the same renderer's still-current entry.
      if (!connections.commitClaim(claim, event.sender, entry)) {
        entry.explicitlyClosed = true;
        abortController.abort();
        return { success: false, error: 'Not connected' };
      }
      claimedEntry = entry;

      // Same orchestrator as the HTTP handler: SSE inherits the SSRF / header /
      // redirect / auth pipeline; every hop is dialled DNS-pinned.
      transport = createSseHopTransport(config, policyConfig, pinned);
      const result = await executeHttpProxyStreaming(
        {
          // graphql-sse (#889) POSTs its operation; plain SSE stays a GET.
          method: config.jsonBody !== undefined ? 'POST' : 'GET',
          url: policyConfig.url,
          headers: { Accept: 'text/event-stream', ...(config.headers ?? {}) },
          ...(config.jsonBody !== undefined
            ? { bodyType: 'json' as const, data: config.jsonBody }
            : {}),
          timeout: policyConfig.timeout,
          // Never replay main-resolved credentials across a redirect (scheme
          // downgrade / path change): a 3xx is returned unfollowed → error.
          ...(materialize
            ? { redirectPolicy: { maxRedirects: 0 } }
            : config.stripOnOriginChange?.length
              ? { redirectPolicy: { stripOnOriginChange: config.stripOnOriginChange } }
              : {}),
        },
        transport.fetcher,
        // Same outbound-network policy as every other desktop transport
        // (Settings → Security), so localhost/private-IP rules stay consistent.
        // `signal` lets disconnect / renderer destroy / teardown abort the
        // upstream request and its read loop, not just our bookkeeping.
        { ...getExecutionPolicy().security, signal: abortController.signal }
      );

      if (!result.ok) {
        const message = redact(withoutProxyWording(result.payload.error));
        if (connections.get(connectionId, webContentsId) === entry) {
          connections.emit(connectionId, webContentsId, 'error', { message });
          connections.emitAndRemove(connectionId, webContentsId, 'close', { reason: message });
        }
        return { success: false, error: message };
      }

      const response = result.response;
      if (response.status < 200 || response.status >= 300) {
        // A bounded run shows the body as the answer's (as `restura run` does):
        // bounded in bytes and time, and read while the entry is live so a
        // disconnect aborts it. Never with main-resolved credentials (#882): a
        // reflected secret could be encoded past the redactor, so that body is
        // released unread, as before.
        let body: string | undefined;
        if (materialize) discardBody(response.body);
        else {
          body = await readSseErrorBody(response.body, {
            timeoutMs: SSE_ERROR_BODY_TIMEOUT_MS,
          }).then(
            (read) => read.text,
            () => undefined
          );
        }
        const message = redact(`HTTP ${response.status} ${response.statusText}`);
        if (connections.get(connectionId, webContentsId) === entry) {
          connections.emit(connectionId, webContentsId, 'error', {
            message: redact(sseRefusalMessage(response.status, response.statusText, body)),
          });
          connections.emitAndRemove(connectionId, webContentsId, 'close', {
            reason: `HTTP ${response.status}`,
            fatal: true,
          } satisfies SseClosePayload);
        }
        return {
          success: false,
          error: message,
          status: response.status,
          statusText: redact(response.statusText),
          ...(body !== undefined ? { body } : {}),
        } satisfies SseConnectResult;
      }

      if (connections.get(connectionId, webContentsId) !== entry) {
        discardBody(response.body);
        abortController.abort();
        return { success: false, error: 'Not connected' };
      }
      connections.emit(connectionId, webContentsId, 'open');
      // Drain the stream in the background — we already returned success.
      // 204 / non-event-stream Content-Type: still streamed, but closes fatal.
      const contentType = Object.entries(response.headers ?? {}).find(
        ([k]) => k.toLowerCase() === 'content-type'
      )?.[1];
      transportHandedOff = true;
      const reconnectable = isReconnectableSseResponse(response.status, contentType ?? null);
      // No text of an answer that was asked for with main-resolved credentials (#882).
      const plain = watchForPlainAnswer(response.status, contentType, reconnectable);
      if (materialize) plain.feed = () => {};
      void readStream(entry, response.body ?? null, reconnectable, plain).finally(transport.close);
      return {
        success: true,
        status: response.status,
        statusText: redact(response.statusText),
      } satisfies SseConnectResult;
    } catch (err) {
      if (claimedEntry && connections.get(connectionId, webContentsId) === claimedEntry) {
        connections.remove(connectionId, webContentsId);
      }
      if (err instanceof RedirectPolicyError) {
        const message = redact(err.message);
        log.warn('connect rejected by redirect policy', { connectionId, error: message });
        return { success: false, error: message };
      }
      const message = redact(err instanceof Error ? err.message : 'Connection failed');
      log.warn('connect failed', { connectionId, error: message });
      return { success: false, error: message };
    } finally {
      if (!transportHandedOff) transport?.close();
      connections.releaseClaim(claim);
    }
  });

  ipcMain.handle(
    IPC.sse.disconnect,
    createValidatedEventHandler(IPC.sse.disconnect, SseDisconnectSchema, async (config, event) => {
      // Cancel any connect still in flight (credential materialization or DNS)
      // so it observes a dead claim and never commits or opens a stream. A
      // graphql-sse claim's AbortController is aborted by `disposeClaim`.
      connections.cancelClaim(config.connectionId, event.sender.id);
      // Missing and wrong-owner ids are deliberately indistinguishable.
      connections.cancelForOwner(config.connectionId, event.sender.id);
      return { success: true };
    })
  );
}

export function stopSseCleanup(): void {
  connections.disposeAllClaims();
  connections.disposeAll();
}
