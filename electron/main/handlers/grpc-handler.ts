import { normalizeBinaryMetadata } from '@shared/protocol/grpc-request-policy';
import type { GrpcStatusDetail } from '@shared/protocol/grpc-status-details';
import { MAX_RESPONSE_SIZE } from '@shared/protocol/http-proxy';
import { createLogger } from '@shared/runtime/logger';
import { ipcMain, type WebContents } from 'electron';
import { EVENT_PREFIX, eventChannel, IPC } from '../../shared/channels';
import { createKeyedRateLimiter, rateLimited } from '../ipc/ipc-rate-limiter';
import type { GrpcRequestConfig } from '../ipc/ipc-validators';
import {
  createValidatedEventHandler,
  createValidatedListener,
  GrpcRequestConfigSchema,
  GrpcSendMessageSchema,
  GrpcStreamRequestIdSchema,
} from '../ipc/ipc-validators';
import { type StreamClaim, StreamRegistry } from '../ipc/stream-registry';
import type { LogEntry } from '../lifecycle/request-logger';
import { applyNonSignAtWireAuth } from '../security/auth-applier';
import { materializeExternalProtocolAuth } from '../security/external-secret-materializer';
import {
  executeConnectServerStreamCollect,
  executeConnectUnary,
  resolveGrpcDialAddress,
  runConnectStream,
} from './grpc-connect';
import { type GrpcTlsConfig, resolveGrpcExecutionPolicy } from './grpc-credentials';
import { estimateSize, sanitizeErrorMessage } from './grpc-response-utils';
import type { PinnedDial } from './grpc-transport';
import {
  disposeAllUnaryCalls,
  registerGrpcCancelRequestIPC,
  runTrackedUnaryCall,
  unaryResult,
} from './grpc-unary-calls';

export { sanitizeErrorMessage } from './grpc-response-utils';

const log = createLogger('grpc');

// Unary / buffered `grpc:request` sends. Same rationale and ceiling as the
// HTTP limiter: the renderer is trusted, and collection runs, retries and
// load-style runs fire many calls a minute — 30/min turned a 31-request gRPC
// collection run into self-inflicted "Rate limit exceeded" failures. The
// limiter only backstops runaway loops.
export const grpcRateLimiter = createKeyedRateLimiter(6000, 60_000);
// Live stream opens (`grpc:start-stream`): each holds an HTTP/2 stream open,
// so a lower ceiling — still well above interactive and collection-run use.
export const grpcStreamRateLimiter = createKeyedRateLimiter(600, 60_000);

// Belt-and-braces guard on the stream id used to key activeCalls.
const SAFE_GRPC_ID_RE = /^[a-zA-Z0-9_-]+$/;

interface GrpcResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  message?: unknown;
  messages?: unknown[];
  trailers: Record<string, string>;
  error?: string;
  details?: string;
  /** Decoded google.rpc.Status error details (#883) — server data, passed through. */
  statusDetails?: GrpcStatusDetail[];
}

interface ActiveCall {
  cancel: () => void;
  write: (msg: unknown) => void;
  end: () => void;
  /**
   * Abort the call AND emit its terminal event (CANCELLED + reason) to the
   * renderer, so every termination path settles the UI. Idempotent.
   */
  terminate: (code: number, details: string) => void;
  generation: symbol;
  createdAt: number;
  /** Last inbound/outbound traffic — the idle sweep keys off this, not age. */
  lastActivityAt: number;
  requestId: string; // Request ID for tracking
  /** webContents.id of the renderer that started the stream — used for renderer-destroyed teardown. */
  webContentsId: number;
}

// Store active calls for streaming. The registry owns the map + renderer-destroyed
// cleanup (dispose = terminate the call with a final CANCELLED event; a destroyed
// renderer simply doesn't receive it). gRPC keeps its own bespoke bits — the
// idle-stream sweeper (lastActivityAt), the duplicate-id rejection (tryAdd, not
// the replacing add), and the pending-stream write buffer — as custom logic over
// get()/values()/tryAdd() and the claims' fields.
const activeCalls = new StreamRegistry<ActiveCall, PendingStreamFields>({
  dispose: (c) => c.terminate(GRPC_CANCELLED, 'Stream cancelled'),
});

// `grpc:start-stream` is async (it awaits a DNS SSRF pre-flight before it can
// register the ActiveCall). A `grpc:send-message` / `grpc:end-stream` that races
// ahead of that registration would otherwise be dropped silently — losing the
// first client/bidi message or a premature half-close. Buffer those per
// requestId and flush them in addActiveCall. Bounded (per-id + claim count) so a
// renderer that starts streams which never finish DNS can't grow this unbounded.
interface PendingStreamFields {
  writes: unknown[];
  end: boolean;
  createdAt: number;
  /** More than MAX_PENDING_WRITES raced ahead — the stream is failed on registration. */
  overflowed: boolean;
}

const MAX_PENDING_WRITES = 256;
const MAX_PENDING_STREAMS = 100;
// A pending buffer only bridges the start-stream DNS pre-flight (seconds); one
// that hasn't been flushed within this window belongs to an id that will never
// register (renderer bug or dead renderer) and is evicted by the stale sweep.
const PENDING_TTL_MS = 60 * 1000;

// Reserve a stream id synchronously before start-stream awaits DNS. Controls
// may buffer only against this creator-owned claim; an unknown or wrong-owner
// id is indistinguishable and remains a no-op.
// gRPC's extras stay here: a stream id is refused while its call is live (no
// reconnect semantics, unlike the other protocols) and pending claims have their
// own cap and TTL sweep.
const reservePendingStream = (
  id: string,
  sender: WebContents
): StreamClaim<ActiveCall, PendingStreamFields> | undefined => {
  if (activeCalls.has(id, sender.id) || activeCalls.pendingCount() >= MAX_PENDING_STREAMS) {
    return undefined;
  }
  return activeCalls.reserveClaim(id, sender, {
    writes: [],
    end: false,
    createdAt: Date.now(),
    overflowed: false,
  });
};

const GRPC_CANCELLED = 1;
const GRPC_RESOURCE_EXHAUSTED = 8;

/**
 * A live stream with no traffic in either direction for this long is treated as
 * orphaned and reaped (with a final CANCELLED event). Activity — not age — is
 * what counts, so a busy watch/subscribe stream runs for as long as the user
 * keeps it open (GRPC-3, #879). A renderer that goes away is handled separately
 * by the registry's renderer-destroyed cleanup.
 */
export const STREAM_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Deadline applied to the buffered `grpc:request` path (unary + collected
 * server-streaming) when the caller sends none — that path must always end.
 * "No deadline" (timeoutMs 0 / omitted) is honoured only for live streams.
 */
export const DEFAULT_SYNC_DEADLINE_MS = 30_000;

/**
 * Reap idle streams (no traffic for {@link STREAM_IDLE_TIMEOUT_MS}) and stale
 * pending buffers. Each reaped stream gets a terminal CANCELLED event so the
 * renderer leaves its "streaming" state. Exported (with an injectable clock)
 * for tests; the interval in {@link startStreamCleanup} drives it in the app.
 */
export function sweepIdleStreams(now: number = Date.now()): void {
  // Collect first, then terminate — terminate() removes the entry, so mutating
  // the map mid-iteration is avoided.
  const idleCalls: ActiveCall[] = [];
  for (const call of activeCalls.values()) {
    if (now - call.lastActivityAt > STREAM_IDLE_TIMEOUT_MS) idleCalls.push(call);
  }
  for (const call of idleCalls) {
    try {
      call.terminate(
        GRPC_CANCELLED,
        `Stream cancelled: idle for ${STREAM_IDLE_TIMEOUT_MS / 60_000} minutes with no messages`
      );
      // Belt-and-braces: drop the entry even if terminate bailed early.
      activeCalls.remove(call.requestId, call.webContentsId);
    } catch (error) {
      log.error('error canceling idle stream', {
        streamId: call.requestId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    log.info('cleaned up idle stream', { streamId: call.requestId });
  }
  // Evict pending buffers whose stream never registered — without this they
  // survive renderer death and park up to MAX_PENDING_STREAMS × MAX_PENDING_WRITES
  // payloads until quit.
  for (const pending of activeCalls.pendingClaims()) {
    if (now - pending.createdAt > PENDING_TTL_MS) {
      activeCalls.releaseClaim(pending);
      log.info('evicted stale pending stream buffer', { streamId: pending.connectionId });
    }
  }
}

// Run cleanup every minute
let cleanupInterval: NodeJS.Timeout | null = null;

export function startStreamCleanup(): void {
  if (cleanupInterval) return; // Already running
  cleanupInterval = setInterval(() => sweepIdleStreams(), 60 * 1000);
}

export function stopStreamCleanup(): void {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
  // Cancel all active streams so we don't block process exit (dispose = cancel).
  activeCalls.disposeAll();
  activeCalls.clearClaims();
  disposeAllUnaryCalls();
}

// Safe method to add a stream with collision detection. `sender` is threaded to
// the registry so renderer-destroyed cleanup is wired at store time (tryAdd binds
// it; if the renderer already died, it disposes immediately).
const addActiveCall = (
  id: string,
  sender: Electron.WebContents,
  call: Omit<ActiveCall, 'createdAt' | 'lastActivityAt' | 'requestId'>,
  claim: StreamClaim<ActiveCall, PendingStreamFields>
): boolean => {
  if (!activeCalls.isClaimLive(claim)) return false;
  const now = Date.now();
  const entry: ActiveCall = { ...call, createdAt: now, lastActivityAt: now, requestId: id };
  // tryAdd rejects a duplicate id (a renderer bug) rather than replacing.
  if (!activeCalls.tryAdd(id, sender, entry)) {
    log.warn('duplicate stream rejected', { streamId: id });
    // Drop any writes/half-close that raced in under this id — the stream was
    // rejected, so they'd otherwise orphan in the pending claim until the size cap
    // or stopStreamCleanup evicts them.
    activeCalls.releaseClaim(claim);
    return false;
  }
  // Flush any writes / half-close that raced ahead of registration (see
  // PendingStreamFields). For server-streaming write/end are no-ops, so this
  // is harmless there.
  activeCalls.releaseClaim(claim);
  // Dropping the excess would send a silently truncated client stream; fail it
  // instead so the renderer sees why.
  if (claim.overflowed) {
    call.terminate(
      GRPC_RESOURCE_EXHAUSTED,
      `More than ${MAX_PENDING_WRITES} messages were sent before the stream opened`
    );
    return true;
  }
  for (const msg of claim.writes) call.write(msg);
  if (claim.end) call.end();
  return true;
};

// Safe method to remove a stream
const removeActiveCall = (id: string, webContentsId: number, generation: symbol): void => {
  if (activeCalls.get(id, webContentsId)?.generation === generation) {
    activeCalls.remove(id, webContentsId);
  }
};

// Pull the TLS trust / mTLS material out of a request config for the
// connect-node transport builder (shared by the unary + streaming call paths).
function tlsFromConfig(config: GrpcRequestConfig): GrpcTlsConfig {
  return {
    verifySsl: config.verifySsl,
    clientCert: config.clientCert,
    caCert: config.caCert,
  };
}

/**
 * Merge handle-backed auth resolved main-side into the gRPC metadata record.
 * The renderer drops SecretRef-handle credentials (it can't read plaintext);
 * when `auth` is present we resolve it here via the OS keychain and add the
 * resulting header(s) as lowercase metadata keys (gRPC's canonical form).
 * api-key `in:'query'` placement has no meaning for gRPC, so params are dropped.
 */
export function mergeMainSideAuth(
  metadata: Record<string, string>,
  auth: GrpcRequestConfig['auth']
): Record<string, string> {
  if (!auth) return metadata;
  const { headers } = applyNonSignAtWireAuth(auth as Parameters<typeof applyNonSignAtWireAuth>[0], {
    basicRequiresUsername: true,
  });
  if (Object.keys(headers).length === 0) return metadata;
  const merged = { ...metadata };
  for (const [k, v] of Object.entries(headers)) merged[k.toLowerCase()] = v;
  // A main-resolved credential on a `-bin` key travels base64 like any other.
  return normalizeBinaryMetadata(merged);
}

// Build the connect-node call args (shared by the unary / streaming executors)
// from a request config + its SSRF-validated dial.
function toConnectArgs(config: GrpcRequestConfig, dial: PinnedDial, timeoutMs = config.timeoutMs) {
  return {
    url: config.url,
    dial,
    tls: tlsFromConfig(config),
    service: config.service,
    method: config.method,
    descriptors: config.descriptors,
    protoContent: config.protoContent,
    message: config.message,
    metadata: mergeMainSideAuth(config.metadata, config.auth),
    // 0 / undefined = no deadline (grpc-connect only sets a truthy timeoutMs).
    timeoutMs,
    useCompression: config.useCompression,
    wireProtocol: config.wireProtocol,
  };
}

async function makeGrpcRequest(
  config: GrpcRequestConfig,
  signal?: AbortSignal
): Promise<GrpcResponse> {
  let policyConfig: GrpcRequestConfig;
  try {
    policyConfig = resolveGrpcExecutionPolicy(config);
  } catch (err) {
    const detail = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
    return {
      status: 2,
      statusText: 'UNKNOWN', // code 2 — matches GrpcStatusCodeName
      headers: {},
      trailers: {},
      error: `gRPC setup failed: ${detail}`,
    };
  }
  // SSRF pre-flight before any disk I/O or socket open. Failure surfaces as
  // INVALID_ARGUMENT (code 3) with an explicit "[URL policy]" prefix so the
  // renderer can distinguish URL-policy rejections from a gRPC server that
  // legitimately returns INVALID_ARGUMENT for a malformed request body.
  let grpcDial: PinnedDial;
  try {
    grpcDial = await resolveGrpcDialAddress(policyConfig.url);
  } catch (err) {
    const detail = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
    return {
      status: 3,
      statusText: 'INVALID_ARGUMENT',
      headers: {},
      trailers: {},
      error: `[URL policy] ${detail}`,
      details: `[URL policy] ${detail}`,
    };
  }
  if (signal?.aborted) return unaryResult(GRPC_CANCELLED, 'Request cancelled');

  try {
    policyConfig = {
      ...policyConfig,
      auth: await materializeExternalProtocolAuth(policyConfig.auth),
    };
  } catch (err) {
    const detail = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
    return {
      status: 2,
      statusText: 'UNKNOWN', // code 2 — matches GrpcStatusCodeName
      headers: {},
      trailers: {},
      error: `gRPC setup failed: ${detail}`,
    };
  }
  if (signal?.aborted) return unaryResult(GRPC_CANCELLED, 'Request cancelled');
  // The buffered path always has a deadline — "no deadline" is a live-stream
  // option only (the IPC schema rejects 0 for unary; collected server streams
  // fall back to the default here).
  const shared = {
    ...toConnectArgs(policyConfig, grpcDial, policyConfig.timeoutMs || DEFAULT_SYNC_DEADLINE_MS),
    ...(signal ? { signal } : {}),
  };

  try {
    if (config.methodType === 'unary') {
      const r = await executeConnectUnary(shared);
      const out: GrpcResponse = {
        status: r.status,
        statusText: r.statusText,
        headers: r.headers,
        trailers: r.trailers,
        ...(r.message !== undefined ? { message: r.message } : {}),
      };
      if (r.error) out.error = sanitizeErrorMessage(r.error);
      if (r.details) out.details = sanitizeErrorMessage(r.details);
      if (r.statusDetails) out.statusDetails = r.statusDetails;
      return out;
    }
    if (config.methodType === 'server-streaming') {
      const r = await executeConnectServerStreamCollect(shared);
      const out: GrpcResponse = {
        status: r.status,
        statusText: r.statusText,
        headers: r.headers,
        trailers: r.trailers,
        messages: r.messages,
      };
      if (r.error) out.error = sanitizeErrorMessage(r.error);
      if (r.statusDetails) out.statusDetails = r.statusDetails;
      return out;
    }
    // client/bidi aren't buffered — they run live via grpc:start-stream.
    return {
      status: 2,
      statusText: 'UNKNOWN', // code 2 — matches GrpcStatusCodeName
      headers: {},
      trailers: {},
      error: `Method type ${config.methodType} not supported in synchronous mode`,
    };
  } catch (err: unknown) {
    if (signal?.aborted) return unaryResult(GRPC_CANCELLED, 'Request cancelled');
    const error = err instanceof Error ? err : new Error(String(err));
    return {
      status: 2,
      statusText: 'UNKNOWN', // code 2 — matches GrpcStatusCodeName
      headers: {},
      trailers: {},
      error: `gRPC setup failed: ${sanitizeErrorMessage(error.message)}`,
    };
  }
}

/** Run a buffered call; one with an `id` is cancellable via `grpc:cancel-request`. */
async function runTrackedGrpcRequest(
  config: GrpcRequestConfig,
  sender: WebContents
): Promise<GrpcResponse> {
  if (!config.id) return makeGrpcRequest(config);
  const tracked = await runTrackedUnaryCall(config.id, sender, (signal) =>
    makeGrpcRequest(config, signal)
  );
  return tracked ?? unaryResult(13, `Request with ID ${config.id} is already in flight`);
}

export function registerGrpcHandlerIPC(onComplete?: (entry: LogEntry) => void): void {
  // Start periodic cleanup of stale streams
  startStreamCleanup();

  ipcMain.handle(
    IPC.grpc.request,
    rateLimited(
      grpcRateLimiter,
      createValidatedEventHandler(
        IPC.grpc.request,
        GrpcRequestConfigSchema,
        async (config: GrpcRequestConfig, event) => {
          const startTime = Date.now();
          const result = await runTrackedGrpcRequest(config, event.sender);
          if (onComplete) {
            onComplete({
              ts: startTime,
              method: `${config.service}/${config.method}`,
              url: config.url,
              status: result.status,
              durationMs: Date.now() - startTime,
              protocol: 'grpc',
              error: result.error,
            });
          }
          return result;
        }
      )
    )
  );

  registerGrpcCancelRequestIPC();

  ipcMain.on(
    IPC.grpc.startStream,
    createValidatedListener(
      IPC.grpc.startStream,
      GrpcRequestConfigSchema,
      async (event, config: GrpcRequestConfig) => {
        const requestId = config.id;
        // The schema already enforces this shape; an id we cannot safely put in
        // a channel name has nowhere to report to.
        if (!requestId || !SAFE_GRPC_ID_RE.test(requestId)) {
          log.warn('startStream rejected: missing or unsafe stream id');
          return;
        }

        // Helper: never send to a destroyed renderer. The handler became async
        // for the SSRF pre-flight (DNS lookup), so `event.sender` may have been
        // destroyed by the time we try to report an error. Without this guard
        // the send throws, the rejection escapes `createValidatedListener`'s
        // sync try/catch, and we surface as an unhandled rejection.
        const safeSend = (channel: string, payload: unknown): void => {
          if (event.sender.isDestroyed()) return;
          try {
            event.sender.send(channel, payload);
          } catch {
            // Sender went away mid-send; nothing more to do.
          }
        };

        if (!grpcStreamRateLimiter.check(event.sender.id)) {
          safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
            status: 14,
            details: 'Rate limit exceeded',
          });
          return;
        }

        let policyConfig: GrpcRequestConfig;
        try {
          policyConfig = resolveGrpcExecutionPolicy(config);
        } catch (err) {
          safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
            status: 2,
            details: `gRPC setup failed: ${sanitizeErrorMessage(
              err instanceof Error ? err.message : String(err)
            )}`,
          });
          return;
        }

        // Claim this renderer's id synchronously before the first await. Another
        // renderer may independently use the same external id, while a same-owner
        // duplicate retains the existing duplicate-stream error contract.
        const ownedPending = activeCalls.claimFor(requestId, event.sender.id);
        const ownedActive = activeCalls.getForOwner(requestId, event.sender.id);
        const claim = reservePendingStream(requestId, event.sender);
        if (!claim) {
          if (ownedPending || ownedActive) {
            safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
              status: 13,
              details: `Stream with ID ${requestId} already exists`,
            });
          } else {
            // Pending-stream cap (a destroyed sender is skipped by safeSend).
            safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
              status: 8,
              details: 'Too many pending streams',
            });
          }
          return;
        }

        // Resolve + validate + pin the address before opening a transport
        // (closes the DNS-rebind window).
        let grpcDial: PinnedDial;
        try {
          grpcDial = await resolveGrpcDialAddress(policyConfig.url);
        } catch (err) {
          activeCalls.releaseClaim(claim);
          safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
            status: 3,
            details:
              '[URL policy] ' +
              sanitizeErrorMessage(err instanceof Error ? err.message : String(err)),
          });
          return;
        }

        // Renderer may have been destroyed during the DNS lookup; bail out
        // before allocating cleanup listeners and temp directories.
        if (event.sender.isDestroyed() || !activeCalls.isClaimLive(claim)) {
          activeCalls.releaseClaim(claim);
          return;
        }

        // Preserve the synchronous ownership reservation and the existing
        // DNS-pinning lifecycle above; provider resolution is async and must
        // happen only after this stream is owned by the initiating renderer.
        try {
          policyConfig = {
            ...policyConfig,
            auth: await materializeExternalProtocolAuth(policyConfig.auth),
          };
        } catch (err) {
          // A cancel/teardown while auth was resolving already settled the stream.
          if (!activeCalls.isClaimLive(claim)) return;
          activeCalls.releaseClaim(claim);
          safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
            status: 2,
            details: `gRPC setup failed: ${sanitizeErrorMessage(
              err instanceof Error ? err.message : String(err)
            )}`,
          });
          return;
        }

        // The claim may have been cancelled or the renderer destroyed while auth
        // was materialising: bail quietly (no transport, no spurious "already
        // exists" from the registry once a successor owns the id).
        if (event.sender.isDestroyed() || !activeCalls.isClaimLive(claim)) {
          activeCalls.releaseClaim(claim);
          return;
        }

        // Renderer-destroyed cleanup is wired by addActiveCall → registry.tryAdd
        // (below), once the call is registered. The isDestroyed bail above already
        // covers a renderer that died during the DNS lookup.
        const streamStartTime = Date.now();
        const generation = Symbol(requestId);

        try {
          const capturedHeaders: Record<string, string> = {};
          const capturedTrailers: Record<string, string> = {};
          let finalized = false;

          const cleanup = () => {
            removeActiveCall(requestId, event.sender.id, generation);
          };
          const isCurrentCall = () =>
            activeCalls.get(requestId, event.sender.id)?.generation === generation;
          const touch = () => {
            const current = activeCalls.get(requestId, event.sender.id);
            if (current?.generation === generation) current.lastActivityAt = Date.now();
          };

          // Emit the single terminal event for the stream, carrying the captured
          // response headers + trailers and the real gRPC status. OK → `status`
          // channel; non-OK → `error` channel (mirrors the renderer's split).
          // Guarded so the first terminal signal wins — a connect-node close
          // (status/error), a size-limit trip, or a deadline. Previously this hardcoded
          // status 0 and dropped headers/trailers on every streaming call.
          const finalize = (code: number, details: string, statusDetails?: GrpcStatusDetail[]) => {
            if (finalized || !isCurrentCall()) return;
            finalized = true;
            if (code === 0) {
              safeSend(eventChannel(EVENT_PREFIX.grpc.status, requestId), {
                status: 0,
                details: details || 'OK',
                headers: capturedHeaders,
                trailers: capturedTrailers,
              });
            } else {
              safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
                status: code,
                details: sanitizeErrorMessage(details),
                headers: capturedHeaders,
                trailers: capturedTrailers,
                ...(statusDetails ? { statusDetails } : {}),
              });
            }
            if (onComplete) {
              onComplete({
                ts: streamStartTime,
                method: `${policyConfig.service}/${policyConfig.method}`,
                url: policyConfig.url,
                status: code,
                durationMs: Date.now() - streamStartTime,
                protocol: 'grpc',
                ...(code !== 0 ? { error: sanitizeErrorMessage(details) } : {}),
              });
            }
            cleanup();
          };

          const handleData = (data: unknown) => {
            if (finalized || !isCurrentCall()) return;
            touch();
            // Per-message cap. Live messages are forwarded, not retained in main,
            // so a stream-total cap would only cut long-lived streams short
            // (#879). The transport's readMaxBytes already bounds each message
            // before decode (#929); this bounds the decoded JSON we forward.
            if (estimateSize(data) > MAX_RESPONSE_SIZE) {
              // Cancel the still-registered call first; finalize() then sets the
              // guard so the CANCELLED status the cancel triggers is ignored.
              const current = activeCalls.get(requestId, event.sender.id);
              if (current?.generation !== generation) return;
              current.cancel();
              finalize(
                8, // RESOURCE_EXHAUSTED
                `Message size exceeded maximum limit of ${MAX_RESPONSE_SIZE / 1024 / 1024}MB`
              );
              return;
            }
            safeSend(eventChannel(EVENT_PREFIX.grpc.data, requestId), data);
          };

          // connect-node streaming (server / client / bidi). Reuses the
          // SSRF-validated dial, the runtime registry, and the finalize /
          // handleData / emit plumbing above.
          const controls = runConnectStream(toConnectArgs(policyConfig, grpcDial), {
            onMessage: handleData,
            onHeaders: (h) => {
              if (!isCurrentCall()) return;
              touch();
              Object.assign(capturedHeaders, h);
            },
            onTrailers: (t) => {
              if (isCurrentCall()) Object.assign(capturedTrailers, t);
            },
            onClose: finalize,
            // An abort we didn't initiate through terminate() (which finalizes
            // first) still settles the renderer with a terminal CANCELLED.
            onCancelled: () => finalize(GRPC_CANCELLED, 'Stream cancelled'),
          });
          // Emit the terminal event FIRST (it sets the finalized guard, so the
          // async onCancelled the abort triggers is ignored), then abort.
          const terminate = (code: number, details: string) => {
            finalize(code, details);
            controls.cancel();
          };
          const added = addActiveCall(
            requestId,
            event.sender,
            {
              cancel: controls.cancel,
              write: (msg: unknown) => {
                touch();
                // An outbound message the strict encoder rejects (e.g. unknown
                // keys in block mode, #944) must not vanish in the IPC
                // listener: end the stream with INVALID_ARGUMENT so the
                // renderer sees why.
                try {
                  controls.write(msg);
                } catch (err) {
                  const e = err as { rawMessage?: string; message?: string };
                  terminate(3, e.rawMessage ?? e.message ?? String(err));
                }
              },
              end: () => {
                touch();
                controls.end();
              },
              terminate,
              generation,
              webContentsId: event.sender.id,
            },
            claim
          );
          if (!added) {
            controls.cancel();
            safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
              status: 13,
              details: `Stream with ID ${requestId} already exists`,
            });
          }
        } catch (err: unknown) {
          activeCalls.releaseClaim(claim);
          const error = err instanceof Error ? err : new Error(String(err));
          safeSend(eventChannel(EVENT_PREFIX.grpc.error, requestId), {
            status: 2,
            details: sanitizeErrorMessage(error.message),
          });
          removeActiveCall(requestId, event.sender.id, generation);
        }
      },
      // Fire-and-forget: a rejected payload must still settle the renderer's
      // stream, but only when its id is safe to put in a channel name.
      (event, rawInput, message) => {
        const rawId =
          rawInput && typeof rawInput === 'object' ? (rawInput as { id?: unknown }).id : undefined;
        if (typeof rawId !== 'string' || rawId.length > 64 || !SAFE_GRPC_ID_RE.test(rawId)) {
          return;
        }
        if (event.sender.isDestroyed()) return;
        try {
          event.sender.send(eventChannel(EVENT_PREFIX.grpc.error, rawId), {
            status: 3,
            details: `Invalid stream request: ${sanitizeErrorMessage(message)}`,
          });
        } catch {
          // Sender went away mid-send.
        }
      }
    )
  );

  ipcMain.on(
    IPC.grpc.sendMessage,
    createValidatedListener(
      IPC.grpc.sendMessage,
      GrpcSendMessageSchema,
      (event, [requestId, message]) => {
        const call = activeCalls.getForOwner(requestId, event.sender.id);
        if (call) {
          call.write(message);
          return;
        }
        // Stream not registered yet — start-stream is still resolving DNS.
        // Buffer only for the renderer that reserved the stream id.
        const pending = activeCalls.claimFor(requestId, event.sender.id);
        if (!pending) return;
        if (pending.writes.length < MAX_PENDING_WRITES) pending.writes.push(message);
        else pending.overflowed = true;
      }
    )
  );

  ipcMain.on(
    IPC.grpc.endStream,
    createValidatedListener(
      IPC.grpc.endStream,
      GrpcStreamRequestIdSchema,
      (event, requestId: string) => {
        const call = activeCalls.getForOwner(requestId, event.sender.id);
        if (call) {
          call.end();
          return;
        }
        // Half-close raced ahead of registration — record it for the flush.
        const pending = activeCalls.claimFor(requestId, event.sender.id);
        if (pending) pending.end = true;
      }
    )
  );

  ipcMain.on(
    IPC.grpc.cancelStream,
    createValidatedListener(
      IPC.grpc.cancelStream,
      GrpcStreamRequestIdSchema,
      (event, requestId: string) => {
        activeCalls.cancelClaim(requestId, event.sender.id);
        activeCalls.cancelForOwner(requestId, event.sender.id);
      }
    )
  );
}
