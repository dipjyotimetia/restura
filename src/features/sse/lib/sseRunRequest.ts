/**
 * `sseProtocol.runRequest` (#899): a bounded SSE run with pre-request and test
 * scripts, for the collection runner and the SSE tab's Run button.
 *
 * Semantics match `restura run` (`cli/src/runner/executors/sse.ts`) through
 * `@shared/protocol/sse-run`: the stream is captured for `sseDurationMs`
 * (default 5 s, connect included) or until `sseMaxEvents` kept events, then
 * closed; the request's `eventFilter` keeps only the listed event names; the
 * test script reads `pm.response.messages` and a body of the joined payloads.
 * The upstream's real status reaches the script: a non-2xx answer is a server
 * answer (status, statusText and a bounded body, no events) that test
 * assertions decide, as in the CLI. Only no HTTP answer at all (a connect
 * failure, nothing within the window) is a transport failure: the script still
 * runs against a status-0 response and a collection run fails the item. A
 * stream that breaks after it opened is reported as a transport error too.
 *
 * The stream itself is `sseStartStream` (injected to avoid an import cycle
 * with `protocol.ts`): the proxied fetch on web, the `sse:connect` IPC channel
 * on desktop, so the SSRF / header / auth pipeline is the interactive client's.
 */
import {
  SSE_RUN_DEFAULT_DURATION_MS,
  sseEventFilter,
  sseEventName,
  streamScriptFields,
} from '@shared/protocol/sse-run';
import type { ParsedSseEvent } from '@shared/protocol/sse-stream-reader';
import { runScriptPhase } from '@shared/scripts/script-phase';
import { v4 as uuidv4 } from 'uuid';
import { resolveAuthVariables } from '@/features/auth/lib/resolveAuthVariables';
import type { ProtocolStreamHandle, RunContext } from '@/features/registry/types';
import {
  type PmRunContextOptions,
  readPmRunContextOptions,
  skippedPlaceholderResponse,
} from '@/features/scripts/lib/pmRunContextOptions';
import type { ScriptResult } from '@/features/scripts/lib/scriptExecutor';
import { makeRendererScriptHost } from '@/features/scripts/lib/scriptPhaseHost.renderer';
import { injectString } from '@/features/workflows/lib/variableHelpers';
import type { Response as ApiResponse, Request, SseRequest } from '@/types';
import { injectSseVariables } from '../protocolMeta';

/** `protocolOptions` key: capture window in ms (the CLI's `--sse-duration`). */
export const SSE_DURATION_OPTION = 'sseDurationMs';
/** `protocolOptions` key: stop after this many kept events (the CLI's `--sse-events`). */
export const SSE_MAX_EVENTS_OPTION = 'sseMaxEvents';

/**
 * A run's stream: the events plus the upstream's answer. `status` is the real
 * HTTP status (200 assumed when absent); a non-2xx answer carries its bounded
 * `body` and no events.
 */
export interface SseRunStreamHandle extends ProtocolStreamHandle {
  status?: number;
  statusText?: string;
  body?: string;
}

export type SseStartStream = (
  request: SseRequest,
  ctx: { signal: AbortSignal }
) => Promise<SseRunStreamHandle>;

/** One kept event of a run. */
export interface SseRunEvent {
  event: string;
  data: string;
  lastEventId?: string;
  timestamp: number;
}

function readLimits(raw: Record<string, unknown> | undefined): {
  durationMs: number;
  maxEvents: number | undefined;
} {
  const duration = raw?.[SSE_DURATION_OPTION];
  const max = raw?.[SSE_MAX_EVENTS_OPTION];
  return {
    durationMs:
      typeof duration === 'number' && Number.isFinite(duration) && duration >= 0
        ? duration
        : SSE_RUN_DEFAULT_DURATION_MS,
    maxEvents: typeof max === 'number' && Number.isInteger(max) && max >= 1 ? max : undefined,
  };
}

/** `rs.request` for SSE, as `restura run` gives it: the URL as saved, method `SSE`. */
function scriptRequestContext(request: SseRequest) {
  return { url: request.url, method: 'SSE', headers: {} };
}

function abortError(): DOMException {
  return new DOMException('Request aborted', 'AbortError');
}

type ScriptInfo = NonNullable<PmRunContextOptions['info']> & {
  requestName: string;
  requestId: string;
};

interface Capture {
  events: SseRunEvent[];
  /** Why the stream failed, when it did (not set for the window or event cap ending it). */
  error?: string;
  /** True once the upstream answered (any HTTP status). */
  opened: boolean;
  status?: number;
  statusText?: string;
  /** A non-2xx answer's body. */
  body?: string;
}

/**
 * Open the stream and keep events until the window ends, `maxEvents` is
 * reached, the stream ends, or `signal` aborts. Never throws: a user abort is
 * read from `signal` by the caller.
 */
async function captureStream(
  request: SseRequest,
  startStream: SseStartStream,
  signal: AbortSignal,
  limits: { durationMs: number; maxEvents: number | undefined }
): Promise<Capture> {
  const capture: Capture = { events: [], opened: false };
  const keep = sseEventFilter(request.eventFilter);
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal.aborted) ctrl.abort();
  else signal.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, limits.durationMs);
  const stopped = new Promise<'stop'>((resolve) => {
    if (ctrl.signal.aborted) resolve('stop');
    else ctrl.signal.addEventListener('abort', () => resolve('stop'), { once: true });
  });

  let handle: SseRunStreamHandle | undefined;
  try {
    handle = await startStream(request, { signal: ctrl.signal });
    capture.opened = true;
    capture.status = handle.status ?? 200;
    capture.statusText = handle.statusText ?? (handle.status === undefined ? 'OK' : '');
    if (handle.body !== undefined) capture.body = handle.body;
    const iterator = handle.events[Symbol.asyncIterator]();
    try {
      while (true) {
        const pending = iterator.next();
        // A read still pending when the window ends may reject later.
        pending.catch(() => undefined);
        const next = await Promise.race([pending, stopped]);
        if (next === 'stop' || next.done) break;
        const ev = next.value as ParsedSseEvent;
        const name = sseEventName(ev.event);
        if (keep && !keep(name)) continue;
        capture.events.push({
          event: name,
          data: ev.data,
          ...(ev.lastEventId ? { lastEventId: ev.lastEventId } : {}),
          timestamp: Date.now(),
        });
        if (limits.maxEvents !== undefined && capture.events.length >= limits.maxEvents) break;
      }
    } finally {
      // Not awaited: a generator parked on a read only settles once it ends.
      iterator.return?.(undefined)?.catch(() => undefined);
    }
  } catch (error) {
    if (!signal.aborted) {
      capture.error =
        timedOut && !capture.opened
          ? `SSE upstream sent no response within ${limits.durationMs}ms`
          : error instanceof Error
            ? error.message
            : String(error);
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    ctrl.abort();
    await handle?.close().catch(() => undefined);
  }
  return capture;
}

export async function runSseRequest(
  rawRequest: Request,
  ctx: RunContext,
  startStream: SseStartStream
): Promise<ApiResponse> {
  if (rawRequest.type !== 'sse') {
    throw new Error(`SSE protocol cannot run ${rawRequest.type} request`);
  }
  if (ctx.signal.aborted) throw abortError();
  const raw = rawRequest as SseRequest;
  const opts = readPmRunContextOptions(ctx.protocolOptions);
  const limits = readLimits(ctx.protocolOptions);
  const scriptEnvVars: Record<string, string> = { ...(ctx.variables ?? {}) };
  const scriptInfo: ScriptInfo = { requestName: raw.name, requestId: raw.id, ...opts.info };
  const scriptPhase = (phase: 'prerequest' | 'test') => ({
    envVars: scriptEnvVars,
    environmentVars: opts.environmentVars,
    collectionVars: opts.collectionVars,
    iterationData: opts.iterationData,
    info: scriptInfo,
    location: opts.location,
    host: makeRendererScriptHost({
      variables: scriptEnvVars,
      inheritedHeaders: {},
      secretNames: ctx.secretNames,
      signal: ctx.signal,
      // rs.judge is wired on the test phase only: a response exists to judge.
      ...(phase === 'test' ? { judge: true } : {}),
      collectionId: opts.collectionId,
    }),
  });

  let preRequestResult: ScriptResult | undefined;
  let testResult: ScriptResult | undefined;
  const report = () => {
    if (!ctx.onScriptResult || (!preRequestResult && !testResult)) return;
    ctx.onScriptResult({
      ...(preRequestResult ? { preRequest: preRequestResult } : {}),
      ...(testResult ? { test: testResult } : {}),
    });
  };

  if (raw.preRequestScript?.trim()) {
    const pre = await runScriptPhase({
      phase: 'prerequest',
      script: raw.preRequestScript,
      request: scriptRequestContext(raw),
      ...scriptPhase('prerequest'),
      absorb: { into: scriptEnvVars, variables: 'always' },
    });
    preRequestResult = pre.result;
    if (opts.honorSkipRequest && pre.skipRequested) {
      report();
      return skippedPlaceholderResponse(raw.id);
    }
  }

  // Resolve with the post-pre-request variables, so a script can set the URL,
  // a header or the token for this stream.
  let request: SseRequest;
  try {
    const injected = injectSseVariables(raw, scriptEnvVars, ctx.secretNames) as SseRequest;
    request = injected.auth
      ? {
          ...injected,
          auth: resolveAuthVariables(injected.auth, (text) =>
            injectString(text, scriptEnvVars, ctx.secretNames)
          ),
        }
      : injected;
  } catch (error) {
    report();
    throw error;
  }

  const started = Date.now();
  const capture = await captureStream(request, startStream, ctx.signal, limits);
  if (ctx.signal.aborted) {
    report();
    throw abortError();
  }
  if (capture.error) ctx.onTransportError?.(capture.error);

  const time = Date.now() - started;
  const fields = streamScriptFields(capture.events.map((e) => e.data));
  // A stream that never got an answer has no status (the CLI's transport error).
  const status = capture.opened ? (capture.status ?? 200) : 0;
  const statusText = capture.opened ? (capture.statusText ?? '') : '';
  // A non-2xx answer's body is what the script reads (as `restura run` gives it).
  if (capture.body !== undefined && fields.messages.length === 0) fields.body = capture.body;
  const size = new TextEncoder().encode(fields.body).length;
  const response: ApiResponse = {
    id: uuidv4(),
    requestId: raw.id,
    status,
    statusText: capture.error && !capture.opened ? capture.error : statusText,
    headers: {},
    body: fields.body,
    size,
    time,
    timestamp: Date.now(),
  };

  if (raw.testScript?.trim()) {
    const test = await runScriptPhase({
      phase: 'test',
      script: raw.testScript,
      request: scriptRequestContext(raw),
      response: {
        status,
        statusText,
        headers: {},
        messages: fields.messages,
        body: fields.body,
        time,
        size,
      },
      ...scriptPhase('test'),
    });
    testResult = test.result;
  }

  report();
  return response;
}
