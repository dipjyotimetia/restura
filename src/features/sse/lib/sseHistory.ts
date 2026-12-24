import { isLiveStatus } from '@/lib/shared/connection-lifecycle';
import {
  createSessionRecorder,
  missedRows,
  type SessionRecorder,
} from '@/store/lib/historySession';
import { useHistoryStore } from '@/store/useHistoryStore';
import type { SseRequest } from '@/types';
import { type SseConnection, type SseLogEntry, useSseStore } from '../store/useSseStore';

/**
 * One History entry per user-started SSE stream (#904): the session starts
 * when the stream first reaches `connected` and the entry is written when it
 * ends (stopped, failed for good, or its tab closed), with the start/end
 * time, the number of events received and a bounded sample of them.
 * Auto-reconnects stay inside one session. Pending streams are keyed by
 * connection and tracked from a store subscription, so a stream whose tab is
 * in the background (or with no SSE tab mounted) is still recorded.
 * `addHistoryItem` redacts inline credentials, URL secrets and the sample
 * the same way it does for HTTP.
 */
interface Tracked {
  request: SseRequest;
  url: string;
  /** Set once the stream connects. */
  recorder?: SessionRecorder;
  /** Id of the last log row absorbed; later rows are new. */
  lastSeenId?: string;
  log?: readonly SseLogEntry[];
  /** Rows the log had taken in by then, evicted ones included. */
  appended?: number;
}

const tracked = new Map<string, Tracked>();
let unsubscribe: (() => void) | null = null;

function release(): void {
  unsubscribe?.();
  unsubscribe = null;
}

function indexAfter(log: readonly SseLogEntry[], id: string | undefined): number {
  if (id === undefined) return 0;
  for (let i = log.length - 1; i >= 0; i--) if (log[i]?.id === id) return i + 1;
  return 0; // cleared log: every row is new
}

function absorb(entry: Tracked, recorder: SessionRecorder, connection: SseConnection): void {
  const { log } = connection;
  if (log === entry.log) return;
  const appended = log.length + (connection.droppedCount ?? 0);
  const start = indexAfter(log, entry.lastSeenId);
  recorder.countMissed(missedRows(entry.appended ?? 0, appended, log.length - start));
  entry.log = log;
  entry.appended = appended;
  for (let i = start; i < log.length; i++) {
    const row = log[i];
    if (row?.kind !== 'event') continue;
    recorder.push({
      direction: 'received',
      label: row.event,
      payload: row.data,
      timestamp: row.timestamp,
    });
  }
  if (log.length > 0) entry.lastSeenId = log[log.length - 1]?.id;
}

function end(connectionId: string, entry: Tracked, recorder: SessionRecorder): void {
  tracked.delete(connectionId);
  useHistoryStore.getState().addHistoryItem(entry.request, undefined, entry.url, recorder.finish());
}

function flush(): void {
  if (tracked.size === 0) {
    release();
    return;
  }
  const { connections } = useSseStore.getState();
  for (const [connectionId, entry] of tracked) {
    const connection = connections[connectionId];
    const { recorder } = entry;
    if (connection === undefined) {
      // Tab closed: a stream that connected is recorded, one that never did is dropped.
      if (recorder) end(connectionId, entry, recorder);
      else tracked.delete(connectionId);
      continue;
    }
    if (recorder) {
      absorb(entry, recorder, connection);
      if (!isLiveStatus(connection.status)) end(connectionId, entry, recorder);
    } else if (connection.status === 'connected') {
      entry.recorder = createSessionRecorder();
      entry.log = connection.log;
      entry.appended = connection.log.length + (connection.droppedCount ?? 0);
      entry.lastSeenId = connection.log[connection.log.length - 1]?.id;
    }
  }
  // Nothing left to wait for: stop running on every SSE store update.
  if (tracked.size === 0) release();
}

/** Record a history entry for this connection's next session (connect → end). */
export function queueSseHistory(connectionId: string, request: SseRequest, url: string): void {
  // A reconnect from the UI ends the previous session first.
  const previous = tracked.get(connectionId);
  if (previous?.recorder) end(connectionId, previous, previous.recorder);
  tracked.set(connectionId, { request, url });
  unsubscribe ??= useSseStore.subscribe(flush);
  flush();
}

/**
 * The user stopped the stream: one that never connected is dropped; one that
 * did is written once its status leaves the live states.
 */
export function cancelSseHistory(connectionId: string): void {
  if (tracked.get(connectionId)?.recorder) return;
  tracked.delete(connectionId);
  if (tracked.size === 0) release();
}

/** True while a store subscription is held (test seam). */
export function isSseHistorySubscribedForTests(): boolean {
  return unsubscribe !== null;
}

/** Test seam. */
export function resetSseHistoryForTests(): void {
  tracked.clear();
  release();
}
