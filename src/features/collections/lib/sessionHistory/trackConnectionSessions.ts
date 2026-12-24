/**
 * Records one History entry per WebSocket / Socket.IO / Kafka / MQTT session
 * (#904). A session starts when a connection reaches `connected` and ends
 * when it is no longer live (disconnected, failed, or its tab closed); the
 * entry is written then, with the connection settings snapshotted at connect
 * time (the same shape the connection saves as a collection item), the
 * session's start/end time, sent/received counts and a bounded transcript
 * sample. Auto-reconnects stay inside one session.
 *
 * Runs off a store subscription, so a background tab's session is recorded
 * too. `addHistoryItem` redacts the snapshot (credential rows, URL userinfo,
 * Socket.IO handshake auth, inline auth secrets) and the sample.
 */

import { isLiveStatus } from '@/lib/shared/connection-lifecycle';
import {
  createSessionRecorder,
  missedRows,
  type SessionMessageInput,
  type SessionRecorder,
} from '@/store/lib/historySession';
import { tabScopeItemId } from '@/store/lib/tabs';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { ConnectionPresetRequest } from '@/types';

interface CappedConnection {
  /** Rows the log's cap has evicted since the last clear. */
  droppedCount?: number | undefined;
}

interface SessionStore<C> {
  getState: () => {
    connections: Record<string, C | undefined>;
    connectionByTabId: Record<string, string | undefined>;
  };
  subscribe: (listener: () => void) => () => void;
}

export interface ConnectionSessionAdapter<C extends CappedConnection, M extends { id: string }> {
  store: SessionStore<C>;
  status: (conn: C) => string;
  messages: (conn: C) => readonly M[];
  /** A sent / received message for the transcript, or null for system rows. */
  toMessage: (message: M) => SessionMessageInput | null;
  /** The connection's settings as a collection-item snapshot (history keeps no templates). */
  snapshot: (conn: C, name: string) => ConnectionPresetRequest;
  /** Entry name when the connection's tab has none. */
  fallbackName: string;
}

interface Session<M> {
  recorder: SessionRecorder;
  request: ConnectionPresetRequest;
  /** The collection item the tab was opened from, if any. */
  originItemId?: string;
  /** Id of the last message absorbed; later ones are new. */
  lastSeenId: string | undefined;
  messages: readonly M[] | undefined;
  /** Rows the log had taken in by then, evicted ones included. */
  appended: number;
}

/** Index after the message with `id` (rows are replaced on update, ids stay), or 0. */
function indexAfter(messages: readonly { id: string }[], id: string | undefined): number {
  if (id === undefined) return 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.id === id) return i + 1;
  }
  // A cleared (or fully evicted) log no longer holds it: everything is new.
  return 0;
}

/** The tab holding `connectionId`, if there is one. */
function tabFor(connectionByTabId: Record<string, string | undefined>, connectionId: string) {
  const tabId = Object.keys(connectionByTabId).find((id) => connectionByTabId[id] === connectionId);
  return tabId ? useRequestStore.getState().tabs.find((tab) => tab.id === tabId) : undefined;
}

/**
 * Start recording sessions for one protocol store. Returns a stop function
 * (sessions still open are dropped, not written).
 */
export function trackConnectionSessions<C extends CappedConnection, M extends { id: string }>(
  adapter: ConnectionSessionAdapter<C, M>
): () => void {
  const sessions = new Map<string, Session<M>>();

  const absorb = (session: Session<M>, conn: C) => {
    const messages = adapter.messages(conn);
    const appended = messages.length + (conn.droppedCount ?? 0);
    if (messages === session.messages && appended === session.appended) return;
    const start = indexAfter(messages, session.lastSeenId);
    session.recorder.countMissed(missedRows(session.appended, appended, messages.length - start));
    session.messages = messages;
    session.appended = appended;
    for (let i = start; i < messages.length; i++) {
      const input = adapter.toMessage(messages[i] as M);
      if (input) session.recorder.push(input);
    }
    // An emptied log keeps the old id: nothing matches it, so the next rows all count.
    if (messages.length > 0) session.lastSeenId = messages[messages.length - 1]?.id;
  };

  const end = (connectionId: string, session: Session<M>) => {
    sessions.delete(connectionId);
    useHistoryStore
      .getState()
      .addHistoryItem(
        session.request,
        undefined,
        undefined,
        session.recorder.finish(),
        session.originItemId
      );
  };

  const onChange = () => {
    const { connections, connectionByTabId } = adapter.store.getState();
    for (const [connectionId, session] of sessions) {
      const conn = connections[connectionId];
      if (conn === undefined) {
        end(connectionId, session); // tab closed while connected
        continue;
      }
      absorb(session, conn);
      if (!isLiveStatus(adapter.status(conn))) end(connectionId, session);
    }
    for (const [connectionId, conn] of Object.entries(connections)) {
      if (!conn || sessions.has(connectionId) || adapter.status(conn) !== 'connected') continue;
      const tab = tabFor(connectionByTabId, connectionId);
      const tabName = tab?.request.name;
      const name = tabName?.trim() ? tabName : adapter.fallbackName;
      const originItemId = tabScopeItemId(tab);
      const messages = adapter.messages(conn);
      sessions.set(connectionId, {
        recorder: createSessionRecorder(),
        request: adapter.snapshot(conn, name),
        ...(originItemId !== undefined && { originItemId }),
        // Messages logged before this connect belong to an earlier session.
        lastSeenId: messages[messages.length - 1]?.id,
        messages,
        appended: messages.length + (conn.droppedCount ?? 0),
      });
    }
  };

  const unsubscribe = adapter.store.subscribe(onChange);
  onChange();
  return () => {
    unsubscribe();
    sessions.clear();
  };
}

type Direction = SessionMessageInput['direction'];

/** `sent` / `received` rows only; system rows are not part of the transcript. */
export function directionOf(direction: string): Direction | null {
  if (direction === 'sent') return 'sent';
  if (direction === 'received' || direction === 'ack') return 'received';
  return null;
}

export function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/** History keeps the connection, not its saved messages (they live on the collection item). */
export const withoutTemplates = <T extends { templates: unknown[] }>(preset: T): T => ({
  ...preset,
  templates: [],
});
