import { sanitizeConsoleText } from '@/lib/shared/console-sanitization';
import type { HistorySession, HistorySessionMessage } from '@/types';

/**
 * Bounds of a streaming-session history entry (#904). History is one blob
 * rewritten on every send, so a session keeps counts for the whole run but
 * only the first `head` and last `tail` messages, each a redacted preview of
 * at most `previewChars`: an entry stays a few KB however long it ran.
 */
export const HISTORY_SESSION_LIMITS = {
  head: 5,
  tail: 5,
  previewChars: 512,
  labelChars: 128,
  /** Redaction (JSON parse + token patterns) reads at most this much of a payload. */
  scanChars: 16 * 1024,
} as const;

const MAX_SAMPLE = HISTORY_SESSION_LIMITS.head + HISTORY_SESSION_LIMITS.tail;
const REDACTED = '[REDACTED]';

export interface SessionMessageInput {
  direction: 'sent' | 'received';
  label?: string;
  payload: string;
  timestamp?: number;
}

interface Kept {
  direction: 'sent' | 'received';
  label?: string;
  /** Raw payload clipped to `scanChars`; redacted only when the session ends. */
  payload: string;
  /** Length of the payload before clipping. */
  length: number;
  timestamp: number;
}

export interface SessionRecorder {
  readonly startedAt: number;
  push: (message: SessionMessageInput) => void;
  /** Count received messages that a full log evicted before they could be read. */
  countMissed: (received: number) => void;
  finish: (endedAt?: number) => HistorySession;
}

/**
 * How many rows a capped log took in and evicted again between two looks at it
 * (a flood lands in batches larger than the cap). `appended` is every row since
 * the last clear: rows in the log plus the evicted ones. Only inbound rows come
 * in batches, so the missed ones were received.
 */
export function missedRows(before: number, appended: number, newRowsSeen: number): number {
  return Math.max(0, appended - (appended < before ? 0 : before) - newRowsSeen);
}

const clip = (value: string, limit: number) =>
  value.length > limit ? value.slice(0, limit) : value;

function maskSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join(REDACTED);
  }
  return out;
}

function toPreview(payload: string, length: number, secrets: readonly string[]): string {
  const redacted = maskSecrets(
    sanitizeConsoleText(clip(payload, HISTORY_SESSION_LIMITS.scanChars)),
    secrets
  );
  return (
    clip(redacted, HISTORY_SESSION_LIMITS.previewChars) +
    (length > HISTORY_SESSION_LIMITS.previewChars ? '…' : '')
  );
}

function toSampleMessage(kept: Kept, secrets: readonly string[]): HistorySessionMessage {
  const preview = toPreview(kept.payload, kept.length, secrets);
  const label =
    kept.label !== undefined
      ? maskSecrets(
          sanitizeConsoleText(clip(kept.label, HISTORY_SESSION_LIMITS.labelChars)),
          secrets
        )
      : undefined;
  return {
    direction: kept.direction,
    ...(label ? { label } : {}),
    preview,
    timestamp: kept.timestamp,
    ...(kept.length > HISTORY_SESSION_LIMITS.previewChars ? { truncated: true } : {}),
  };
}

/**
 * Counts every message of a session and keeps its first and last few. Payloads
 * are clipped as they arrive and redacted once, when the session ends.
 */
export function createSessionRecorder(startedAt: number = Date.now()): SessionRecorder {
  const head: Kept[] = [];
  let tail: Kept[] = [];
  let sent = 0;
  let received = 0;
  return {
    startedAt,
    push(message) {
      if (message.direction === 'sent') sent++;
      else received++;
      const payload = typeof message.payload === 'string' ? message.payload : '';
      const kept: Kept = {
        direction: message.direction,
        ...(message.label ? { label: clip(message.label, HISTORY_SESSION_LIMITS.labelChars) } : {}),
        payload: clip(payload, HISTORY_SESSION_LIMITS.scanChars),
        length: payload.length,
        timestamp: message.timestamp ?? Date.now(),
      };
      if (head.length < HISTORY_SESSION_LIMITS.head) {
        head.push(kept);
        return;
      }
      tail.push(kept);
      if (tail.length > HISTORY_SESSION_LIMITS.tail)
        tail = tail.slice(-HISTORY_SESSION_LIMITS.tail);
    },
    countMissed(count) {
      received += count;
    },
    finish(endedAt = Date.now()) {
      const kept = [...head, ...tail];
      return {
        startedAt,
        endedAt: Math.max(endedAt, startedAt),
        sent,
        received,
        sample: kept.map((k) => toSampleMessage(k, [])),
        omitted: sent + received - kept.length,
      };
    },
  };
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function sampleMessageOf(value: unknown, secrets: readonly string[]): HistorySessionMessage | null {
  if (!value || typeof value !== 'object') return null;
  const m = value as Record<string, unknown>;
  if (m.direction !== 'sent' && m.direction !== 'received') return null;
  if (typeof m.preview !== 'string') return null;
  const preview = m.preview;
  return toSampleMessage(
    {
      direction: m.direction,
      ...(typeof m.label === 'string' ? { label: m.label } : {}),
      payload: clip(preview, HISTORY_SESSION_LIMITS.previewChars),
      length: m.truncated === true ? Number.POSITIVE_INFINITY : preview.length,
      timestamp: isTime(m.timestamp) ? m.timestamp : 0,
    },
    secrets
  );
}

function withinLimits(session: HistorySession): boolean {
  return (
    session.sample.length <= MAX_SAMPLE &&
    session.sample.every(
      (m) =>
        m.preview.length <= HISTORY_SESSION_LIMITS.previewChars + 1 &&
        (m.label === undefined || m.label.length <= HISTORY_SESSION_LIMITS.labelChars)
    )
  );
}

/**
 * A session as history stores it: counts checked, sample capped to the first
 * and last few, previews redacted (console token patterns plus `secrets`, the
 * resolved values of secret variables) and clipped. Undefined for a value that
 * is not a session. Without `secrets`, a session already within bounds is
 * returned as is (load-time check, so a valid row is not rewritten).
 */
export function toHistorySession(
  value: unknown,
  secrets: readonly string[] = []
): HistorySession | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const s = value as Record<string, unknown>;
  if (!isTime(s.startedAt) || !isTime(s.endedAt) || !isCount(s.sent) || !isCount(s.received)) {
    return undefined;
  }
  if (!Array.isArray(s.sample) || !isCount(s.omitted)) return undefined;
  const session = value as HistorySession;
  if (
    secrets.length === 0 &&
    withinLimits(session) &&
    session.sample.every((m) => sampleMessageOf(m, []))
  ) {
    return session;
  }
  const raw = s.sample as unknown[];
  const kept =
    raw.length > MAX_SAMPLE
      ? [...raw.slice(0, HISTORY_SESSION_LIMITS.head), ...raw.slice(-HISTORY_SESSION_LIMITS.tail)]
      : raw;
  const sample = kept.flatMap((m) => sampleMessageOf(m, secrets) ?? []);
  return {
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    sent: s.sent,
    received: s.received,
    sample,
    omitted: Math.max(0, s.sent + s.received - sample.length),
  };
}
