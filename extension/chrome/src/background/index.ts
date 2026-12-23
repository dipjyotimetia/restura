/**
 * Capture service worker. Owns the `chrome.debugger` attachment for the
 * user-selected tab, feeds CDP Network events through the shared `CdpNormalizer`,
 * redacts secrets as exchanges complete, and keeps the session in
 * `chrome.storage.session` so a worker restart mid-capture doesn't lose data:
 * the redacted session plus a small `CaptureMeta` are persisted, and `rehydrate`
 * re-seeds the normalizer and re-attaches the debugger on worker startup.
 *
 * Only ONE tab is captured at a time (the debugger banner makes multi-tab
 * capture hostile UX, and a single attachment keeps the privileged surface
 * minimal; the workers and frames of that tab come with it). Detaches on stop, on tab close, and on external detach.
 */
import { bodyFromBase64, CdpNormalizer } from '@shared/capture/cdp-normalizer';
import { redactExchange } from '@shared/capture/secret-extractor';
import {
  fitToBudget,
  type MeasuredExchange,
  measureExchange,
  SESSION_BUDGET_BYTES,
  withoutContents,
} from '@shared/capture/session-budget';
import type { CapturedBody, CapturedExchange, CaptureSession } from '@shared/capture/types';
import { type CaptureState, requestSchema } from '../lib/messages';
import {
  type CaptureMeta,
  clearMeta,
  loadMeta,
  loadSession,
  saveMeta,
  saveSession,
} from './session-store';

const CDP_VERSION = '1.3';

/** Coalesce a burst of CDP events into one redact-and-persist pass. */
const SYNC_DEBOUNCE_MS = 150;

/** How long "stop" waits for response bodies that are still being read. */
const BODY_GRACE_MS = 1000;

/** Bodies that say nothing about an API and would fill the storage first. */
const SKIPPED_BODY_TYPES = new Set(['Image', 'Media', 'Font']);

interface ActiveCapture extends CaptureMeta {
  normalizer: CdpNormalizer;
  /** Redacted form of each exchange, reused until the exchange changes. */
  redacted: Map<string, MeasuredExchange & { revision: number }>;
  /** Something was already left out, now or in the captures before this one. */
  truncated: boolean;
  /** Shrinks when Chrome rejects a write that should have fitted. */
  budget: number;
  /** Requests whose response body is not worth reading. */
  skippedBodies: Set<string>;
  /** Bodies being read from the browser. */
  pendingBodies: Set<Promise<void>>;
  /** Pending coalesced flush, if any. */
  flushTimer: ReturnType<typeof setTimeout> | null;
  /** The writes so far, in order; a later one never lands before an earlier one. */
  saving: Promise<void>;
}

let activeCapture: ActiveCapture | null = null;

// Start, stop, clear and an external detach all change `activeCapture` across
// awaits (popup and side panel can both send them), so they run one at a time.
let lifecycle: Promise<unknown> = Promise.resolve();

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(task, task);
  lifecycle = run.catch(() => undefined);
  return run;
}

/** Tell open extension pages to read the state again. */
function announceChange(): void {
  chrome.runtime.sendMessage({ type: 'capture:changed' }).catch(() => undefined);
}

function newCapture(meta: CaptureMeta): ActiveCapture {
  return {
    ...meta,
    normalizer: new CdpNormalizer(),
    redacted: new Map(),
    truncated: false,
    budget: SESSION_BUDGET_BYTES,
    skippedBodies: new Set(),
    pendingBodies: new Set(),
    flushTimer: null,
    saving: Promise.resolve(),
  };
}

/** Continue with the session that is stored. */
function seedFrom(capture: ActiveCapture, prior: CaptureSession): void {
  capture.normalizer.seed(prior.exchanges);
  capture.truncated = prior.truncated ?? false;
}

/**
 * One exchange that can't be redacted must not stop the others from being saved,
 * and must not be saved as it is: its bodies go.
 */
function redactAndMeasure(exchange: CapturedExchange): MeasuredExchange {
  try {
    return measureExchange(redactExchange(exchange).exchange);
  } catch {
    return measureExchange(redactExchange(withoutContents(exchange)).exchange);
  }
}

function buildSession(capture: ActiveCapture): CaptureSession {
  const { normalizer, redacted } = capture;
  const measured = normalizer.getExchanges().map((ex) => {
    const revision = normalizer.revisionOf(ex.id);
    const known = redacted.get(ex.id);
    if (known?.revision === revision) return known;
    const entry = { ...redactAndMeasure(ex), revision };
    redacted.set(ex.id, entry);
    return entry;
  });
  const { exchanges, trimmed } = fitToBudget(measured, capture.budget);
  capture.truncated ||= trimmed;
  return {
    id: capture.sessionId,
    createdAt: capture.createdAt,
    exchanges,
    ...(capture.truncated ? { truncated: true } : {}),
  };
}

/**
 * Redact and store the session. Chrome counts storage by its own measure, so a
 * session inside the budget can still be refused: retry with half as much.
 */
async function persist(capture: ActiveCapture): Promise<void> {
  for (;;) {
    const session = buildSession(capture);
    try {
      await saveSession(session);
      break;
    } catch (err) {
      if (capture.budget < 64 * 1024) throw err;
      capture.budget = Math.floor(capture.budget / 2);
    }
  }
  announceChange();
}

function save(capture: ActiveCapture): Promise<void> {
  capture.saving = capture.saving.catch(() => undefined).then(() => persist(capture));
  return capture.saving;
}

/**
 * Persist the session, coalescing rapid CDP events so a busy page produces one
 * redact-and-write per window instead of one per event. No `loadSession` read —
 * the session id/createdAt are cached on the capture, and the normalizer is the
 * source of truth for exchanges.
 */
function scheduleSync(capture: ActiveCapture): void {
  if (activeCapture !== capture || capture.flushTimer) return;
  capture.flushTimer = setTimeout(() => {
    capture.flushTimer = null;
    if (activeCapture === capture) save(capture).catch(() => undefined);
  }, SYNC_DEBOUNCE_MS);
}

/**
 * End a capture: flush the trailing debounce window and drop the resume meta so
 * a later worker restart doesn't try to re-attach. Shared by stop and external
 * detach so neither path silently loses the last batch.
 */
async function finalizeCapture(capture: ActiveCapture): Promise<void> {
  if (capture.flushTimer) clearTimeout(capture.flushTimer);
  capture.flushTimer = null;
  await clearMeta();
  await save(capture);
}

/** Read a body from the browser in the background and hand it to `attach`. */
function fetchBody(
  capture: ActiveCapture,
  target: chrome.debugger.DebuggerSession,
  command: 'Network.getResponseBody' | 'Network.getRequestPostData',
  requestId: string,
  attach: (body: CapturedBody) => void
): void {
  const task = chrome.debugger
    .sendCommand(target, command, { requestId })
    .then((result) => {
      const { body, postData, base64Encoded } = (result ?? {}) as {
        body?: string;
        postData?: string;
        base64Encoded?: boolean;
      };
      const data = body ?? postData;
      if (data === undefined) return;
      attach(base64Encoded ? bodyFromBase64(data) : { text: data });
      scheduleSync(capture);
    })
    // The page moved on and Chrome dropped the body.
    .catch(() => undefined)
    .finally(() => capture.pendingBodies.delete(task));
  capture.pendingBodies.add(task);
}

/**
 * Record a target's network traffic, and that of the workers and cross-origin
 * frames it starts: those are targets of their own, so the tab's own events
 * leave them out. A new target waits until its recording is on, or its first
 * requests would be missed.
 */
async function recordTarget(target: chrome.debugger.DebuggerSession): Promise<void> {
  await chrome.debugger.sendCommand(target, 'Network.enable');
  await chrome.debugger
    .sendCommand(target, 'Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    })
    // Not every kind of target can have children.
    .catch(() => undefined);
}

async function recordChildTarget(target: chrome.debugger.DebuggerSession): Promise<void> {
  try {
    await recordTarget(target);
  } catch {
    /* the target is gone, or has no network of its own */
  } finally {
    await chrome.debugger
      .sendCommand(target, 'Runtime.runIfWaitingForDebugger')
      .catch(() => undefined);
  }
}

async function attachAndRecord(tabId: number): Promise<void> {
  await chrome.debugger.attach({ tabId }, CDP_VERSION);
  try {
    await recordTarget({ tabId });
  } catch (err) {
    // Left attached, the tab could not be captured again.
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    throw err;
  }
}

function onDebuggerEvent(
  source: chrome.debugger.DebuggerSession,
  method: string,
  params?: object
): void {
  const capture = activeCapture;
  if (!capture || source.tabId !== capture.tabId) return;

  if (method === 'Target.attachedToTarget') {
    const { sessionId } = (params ?? {}) as { sessionId?: string };
    if (sessionId) void recordChildTarget({ tabId: capture.tabId, sessionId });
    return;
  }

  const event = (params ?? {}) as {
    requestId?: string;
    type?: string;
    request?: { hasPostData?: boolean; postData?: string };
  };
  const { requestId } = event;
  if (!method.startsWith('Network.') || !requestId) return;
  // Request ids are only unique within a target, and a later capture may reuse them.
  const id = [capture.runId, source.sessionId, requestId].filter(Boolean).join(':');
  const { normalizer, skippedBodies } = capture;
  normalizer.ingest(method, { ...event, requestId: id });
  if (!normalizer.has(id)) return;

  if (method === 'Network.requestWillBeSent') {
    if (SKIPPED_BODY_TYPES.has(event.type ?? '')) skippedBodies.add(id);
    // Chrome leaves a large body out of the event.
    if (event.request?.hasPostData && event.request.postData === undefined) {
      fetchBody(capture, source, 'Network.getRequestPostData', requestId, (body) =>
        normalizer.attachRequestBody(id, body)
      );
    }
  } else if (method === 'Network.loadingFinished' && !skippedBodies.delete(id)) {
    // Lazily pull response bodies once the response has fully loaded.
    fetchBody(capture, source, 'Network.getResponseBody', requestId, (body) =>
      normalizer.attachResponseBody(id, body)
    );
  }
  scheduleSync(capture);
}

/** Records into the session there is, so an earlier capture stays until it is cleared. */
async function startCapture(tabId: number): Promise<void> {
  await stopCapture();
  const prior = await loadSession();
  const meta: CaptureMeta = {
    tabId,
    sessionId: prior?.id ?? `cap_${crypto.randomUUID()}`,
    createdAt: prior?.createdAt ?? Date.now(),
    runId: crypto.randomUUID().slice(0, 8),
  };
  const capture = newCapture(meta);
  if (prior) seedFrom(capture, prior);
  // Set first: events arrive as soon as recording is on.
  activeCapture = capture;
  try {
    await attachAndRecord(tabId);
  } catch (err) {
    activeCapture = null;
    throw err;
  }
  await saveMeta(meta);
  await save(capture);
}

async function stopCapture(): Promise<void> {
  if (!activeCapture) return;
  const capture = activeCapture;
  activeCapture = null;
  await Promise.race([
    Promise.allSettled([...capture.pendingBodies]),
    new Promise((resolve) => setTimeout(resolve, BODY_GRACE_MS)),
  ]);
  // Detach before saving, so a failed save can't leave the tab being debugged.
  // It fails when the tab is already closed.
  await chrome.debugger.detach({ tabId: capture.tabId }).catch(() => undefined);
  await finalizeCapture(capture);
}

/**
 * Drop everything captured so far. While capturing, the normalizer is the
 * source of truth: clearing only the stored session would bring every request
 * back with the next event.
 */
async function clearCapture(): Promise<void> {
  if (!activeCapture) {
    await saveSession(null);
    await clearMeta();
    announceChange();
    return;
  }
  activeCapture.normalizer.clear();
  activeCapture.redacted.clear();
  activeCapture.truncated = false;
  activeCapture.budget = SESSION_BUDGET_BYTES;
  await save(activeCapture);
}

/**
 * Resume a capture after an MV3 worker restart. The redacted session and a
 * `CaptureMeta` survive in `chrome.storage.session`; re-seed the normalizer from
 * the stored exchanges (redaction is idempotent) and re-attach the debugger. If
 * the tab is gone, the stale state is cleared.
 */
async function rehydrate(): Promise<void> {
  if (activeCapture) return;
  const meta = await loadMeta();
  if (!meta) return;
  const capture = newCapture(meta);
  const prior = await loadSession();
  if (prior) seedFrom(capture, prior);
  // Chrome keeps the attachment of a worker that crashed, which would refuse a new
  // one and leave the workers the page starts waiting for this extension.
  await chrome.debugger.detach({ tabId: meta.tabId }).catch(() => undefined);
  activeCapture = capture;
  try {
    await attachAndRecord(meta.tabId);
  } catch {
    // Tab closed or already being debugged: keep what was captured, stop there.
    activeCapture = null;
    await clearMeta();
  }
}

chrome.debugger.onEvent.addListener(onDebuggerEvent);
// External detach (banner cancelled, tab closed). The worker is alive here, so
// finalize: flush the trailing window and clear resume meta so a later restart
// doesn't fight the detach. (Pure SW termination fires no event, leaving meta
// intact for `rehydrate`.)
chrome.debugger.onDetach.addListener((source) => {
  const capture = activeCapture;
  if (capture && source.tabId === capture.tabId) {
    activeCapture = null;
    void serialize(() => finalizeCapture(capture)).catch(() => undefined);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeCapture?.tabId === tabId) void serialize(stopCapture).catch(() => undefined);
});

// Re-attach an in-flight capture after the MV3 worker was recycled.
const rehydrated = rehydrate().catch(() => undefined);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const parsed = requestSchema.safeParse(message);
  if (!parsed.success) {
    sendResponse({ ok: false, error: 'invalid message' });
    return false;
  }
  void (async () => {
    // A message that wakes the worker must not overtake the capture's resume.
    await rehydrated;
    switch (parsed.data.type) {
      case 'capture:start': {
        const { tabId } = parsed.data;
        await serialize(() => startCapture(tabId));
        break;
      }
      case 'capture:stop':
        await serialize(stopCapture);
        break;
      case 'capture:clear':
        await serialize(clearCapture);
        break;
      case 'capture:get':
        break;
    }
    const state: CaptureState = {
      capturing: activeCapture !== null,
      tabId: activeCapture?.tabId ?? null,
      session: await loadSession(),
    };
    sendResponse({ ok: true, state });
  })().catch((err: unknown) => {
    // Without an answer the popup would wait on a page Chrome won't let us attach to.
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
  return true; // async response
});
