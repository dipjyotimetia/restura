/**
 * Memory bound for gRPC stream messages, shared by the renderer and the CLI
 * runner (#1099) so a test script sees the same window on both hosts.
 *
 * The desktop main process caps each message (MAX_RESPONSE_SIZE, #929) but no
 * longer caps a stream's total, so a long-lived watch/subscribe stream would
 * otherwise grow the renderer's message list without limit. Only the most
 * recent messages are kept — at most MAX_RETAINED_STREAM_MESSAGES and
 * MAX_RETAINED_STREAM_BYTES of JSON text — and the number dropped from the
 * front is counted so the UI can say "N earlier messages dropped".
 */

export const MAX_RETAINED_STREAM_MESSAGES = 1000;
/** Same budget the old main-side stream total used (10 MB). */
export const MAX_RETAINED_STREAM_BYTES = 10 * 1024 * 1024;

export interface StreamRetentionLimits {
  maxMessages: number;
  maxBytes: number;
}

const DEFAULT_LIMITS: StreamRetentionLimits = {
  maxMessages: MAX_RETAINED_STREAM_MESSAGES,
  maxBytes: MAX_RETAINED_STREAM_BYTES,
};

/** Retained window: newest-last items, their total size, and how many were dropped. */
export interface RetainedMessages<T> {
  items: T[];
  bytes: number;
  dropped: number;
  /** Per-item UTF-8 sizes parallel to `items`; re-measured when absent. */
  sizes?: number[];
  /**
   * Original 1-based stream positions parallel to `items`. Needed because an
   * oversized message is dropped from the middle of the stream, so
   * `dropped + index + 1` would mislabel everything after it. Absent for
   * windows with no gaps (positions are then `dropped + index + 1`).
   */
  seqs?: number[];
}

const encoder = new TextEncoder();

/** UTF-8 byte length of `text` — the unit the retention budget is expressed in. */
export function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

export function emptyRetained<T>(): RetainedMessages<T> {
  return { items: [], bytes: 0, dropped: 0 };
}

/**
 * Mutable bounded FIFO for a single stream run. Sizes are tracked alongside
 * items so eviction never re-measures. A single message larger than the byte
 * budget is dropped (and counted) rather than retained, so the budget is a hard
 * ceiling even when decoded JSON expands past the wire-level frame cap.
 */
export class StreamMessageBuffer<T> {
  private readonly items: T[] = [];
  private readonly sizes: number[] = [];
  private readonly seqs: number[] = [];
  private bytes = 0;
  private dropped = 0;
  private received = 0;

  private readonly limits: StreamRetentionLimits;

  constructor(limits: StreamRetentionLimits = DEFAULT_LIMITS) {
    this.limits = limits;
  }

  push(item: T, size: number, seq?: number): void {
    this.received += 1;
    const position = seq ?? this.received;
    if (size > this.limits.maxBytes) {
      this.dropped += 1;
      return;
    }
    this.items.push(item);
    this.sizes.push(size);
    this.seqs.push(position);
    this.bytes += size;
    while (
      this.items.length > 1 &&
      (this.items.length > this.limits.maxMessages || this.bytes > this.limits.maxBytes)
    ) {
      this.items.shift();
      this.bytes -= this.sizes.shift() ?? 0;
      this.seqs.shift();
      this.dropped += 1;
    }
  }

  snapshot(): RetainedMessages<T> {
    return {
      items: [...this.items],
      bytes: this.bytes,
      dropped: this.dropped,
      sizes: [...this.sizes],
      seqs: [...this.seqs],
    };
  }
}

/**
 * Immutable append for React state: returns a new window with `text` added and
 * the oldest messages evicted past the limits. Sizes are UTF-8 bytes; retained
 * items keep their measured size so reseeding never re-encodes them.
 */
export function appendRetained(
  prev: RetainedMessages<string>,
  text: string,
  limits: StreamRetentionLimits = DEFAULT_LIMITS
): RetainedMessages<string> {
  const buf = new StreamMessageBuffer<string>(limits);
  // Re-seeding keeps eviction in one place; windows are small (≤ maxMessages).
  // Positions are carried through so a dropped oversized message leaves a gap
  // rather than shifting the labels of everything after it.
  prev.items.forEach((item, i) =>
    buf.push(item, prev.sizes?.[i] ?? utf8Bytes(item), prev.seqs?.[i] ?? prev.dropped + i + 1)
  );
  buf.push(text, utf8Bytes(text), prev.dropped + prev.items.length + 1);
  const next = buf.snapshot();
  return { ...next, dropped: prev.dropped + next.dropped };
}

/** Wrap an already-bounded list (e.g. a finished response's messages). */
export function retainedFrom(items: string[] | undefined, dropped = 0): RetainedMessages<string> {
  const list = items ?? [];
  const sizes = list.map(utf8Bytes);
  return { items: list, bytes: sizes.reduce((n, b) => n + b, 0), dropped, sizes };
}
