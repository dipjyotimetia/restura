import { redactMcpCredentials } from '@shared/secrets/mcp-credential-redaction';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { isElectron } from '@/lib/shared/platform';
import { scrubPersistedConnections } from '@/lib/shared/streamWebPersistence';
import type { KeyValue, McpRoot, McpServerCapabilities, McpTransportType } from '@/types';
import { useMcpClientRequestStore } from './useMcpClientRequestStore';
import { useMcpNotificationStore } from './useMcpNotificationStore';

export type McpConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface McpInvocationLog {
  id: string;
  method: string;
  params?: unknown;
  /** outputSchema snapshot of the tool at invocation time (tools/call only). */
  outputSchema?: unknown;
  result?: unknown;
  error?: string;
  jsonRpcError?: { code: number; message: string; data?: unknown };
  /** User cancelled the call (shown as "cancelled", not as an error). */
  cancelled?: boolean;
  /** Something the call sent as typed, e.g. `{{var}}` tokens that did not resolve (#890). */
  warning?: string;
  durationMs: number;
  timestamp: number;
}

export interface McpConnection {
  id: string;
  url: string;
  transport: McpTransportType;
  headers: KeyValue[];
  status: McpConnectionStatus;
  /** Capabilities surfaced after a successful initialize+list */
  capabilities: McpServerCapabilities | null;
  /** Recent calls for the result viewer & history */
  log: McpInvocationLog[];
  /** stdio only: recent server stderr (bounded, never persisted). */
  stderr?: string;
  lastError?: string;
  createdAt: number;
  /** Roots saved here by older versions; `takeLegacyRoots` moves them to the request. */
  roots?: McpRoot[];
}

interface McpState {
  connections: Record<string, McpConnection>;
  activeConnectionId: string | null;
  /** The connection each MCP tab owns; dropped when the tab closes. */
  connectionByTabId: Record<string, string>;

  createConnection: (url?: string, transport?: McpTransportType, headers?: KeyValue[]) => string;
  removeConnection: (id: string) => void;
  setActiveConnection: (id: string | null) => void;
  /** The tab's connection, created on first use; it also becomes the active one. */
  ensureConnectionForTab: (tabId: string) => string;
  /** Drop a closed tab's connection with everything held for it. */
  cleanupConnectionForTab: (tabId: string) => void;
  /** Remove and return the roots an older version stored on the connection. */
  takeLegacyRoots: (id: string) => McpRoot[] | undefined;

  setUrl: (id: string, url: string) => void;
  setTransport: (id: string, t: McpTransportType) => void;
  /** Replace the whole header list (the key/value table drives edits through this). */
  setHeaders: (id: string, headers: KeyValue[]) => void;

  setStatus: (id: string, status: McpConnectionStatus, error?: string) => void;
  setCapabilities: (id: string, caps: McpServerCapabilities | null) => void;
  resetConnectionSession: (id: string) => void;
  appendLog: (id: string, entry: Omit<McpInvocationLog, 'id' | 'timestamp'>) => void;
  clearLog: (id: string) => void;
  /** Append stdio server stderr, keeping only the most recent MAX_STDERR_CHARS. */
  appendStderr: (id: string, text: string) => void;
  clearStderr: (id: string) => void;

  getActive: () => McpConnection | null;
}

const MAX_LOG = 200;

/**
 * History entries keep at most this much of a result (JSON chars). The newest
 * entry — the one the result panel shows — keeps its full payload; once a newer
 * call pushes it down the log its result is clipped, so 200 entries hold at
 * most ~6 MB of results instead of 200 full tool payloads.
 */
export const MAX_LOG_RESULT_CHARS = 32 * 1024;

/** Marker key a clipped log result carries (see {@link truncatedResultInfo}). */
export const MCP_TRUNCATED_RESULT_KEY = '__resturaTruncated';

export interface McpTruncatedResultInfo {
  originalChars: number;
  preview: string;
}

/** The clip marker of a log result, or undefined when the result is intact. */
export function truncatedResultInfo(result: unknown): McpTruncatedResultInfo | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  const info = (result as Record<string, unknown>)[MCP_TRUNCATED_RESULT_KEY];
  return typeof info === 'object' && info !== null ? (info as McpTruncatedResultInfo) : undefined;
}

function jsonLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * Bound a history entry's result. Keeps `isError` (outcome badges) and a
 * `structuredContent` that fits on its own (schema validation); the rest is
 * replaced by a JSON preview and the original size.
 */
export function compactLogResult(entry: McpInvocationLog): McpInvocationLog {
  if (entry.result === undefined || truncatedResultInfo(entry.result)) return entry;
  let json: string;
  try {
    json = JSON.stringify(entry.result) ?? '';
  } catch {
    json = String(entry.result);
  }
  if (json.length <= MAX_LOG_RESULT_CHARS) return entry;
  const original =
    typeof entry.result === 'object' && entry.result !== null
      ? (entry.result as Record<string, unknown>)
      : {};
  const structured = original.structuredContent;
  const keepStructured =
    structured !== undefined && jsonLength(structured) <= MAX_LOG_RESULT_CHARS / 2;
  return {
    ...entry,
    result: {
      ...(typeof original.isError === 'boolean' ? { isError: original.isError } : {}),
      ...(keepStructured ? { structuredContent: structured } : {}),
      [MCP_TRUNCATED_RESULT_KEY]: {
        originalChars: json.length,
        preview: json.slice(0, MAX_LOG_RESULT_CHARS / 2),
      } satisfies McpTruncatedResultInfo,
    },
  };
}
export const MAX_STDERR_CHARS = 64 * 1024;

export const useMcpStore = create<McpState>()(
  persist(
    (set, get) => ({
      connections: {},
      activeConnectionId: null,
      connectionByTabId: {},

      createConnection: (url = '', transport = 'streamable-http', headers = []) => {
        const id = uuidv4();
        const conn: McpConnection = {
          id,
          url,
          transport,
          headers,
          status: 'disconnected',
          capabilities: null,
          log: [],
          createdAt: Date.now(),
        };
        set((s) => ({ connections: { ...s.connections, [id]: conn }, activeConnectionId: id }));
        return id;
      },

      removeConnection: (id) => {
        set((s) => {
          const { [id]: _, ...rest } = s.connections;
          return {
            connections: rest,
            activeConnectionId: s.activeConnectionId === id ? null : s.activeConnectionId,
            connectionByTabId: Object.fromEntries(
              Object.entries(s.connectionByTabId).filter(([, connectionId]) => connectionId !== id)
            ),
          };
        });
        // Runtime-only per-connection state lives in sibling stores; drop it too.
        useMcpNotificationStore.getState().forgetConnection(id);
        useMcpClientRequestStore.getState().clearConnection(id);
      },

      setActiveConnection: (id) => set({ activeConnectionId: id }),

      ensureConnectionForTab: (tabId) => {
        const { connections, connectionByTabId, activeConnectionId, createConnection } = get();
        const existing = connectionByTabId[tabId];
        if (existing && connections[existing]) {
          if (activeConnectionId !== existing) set({ activeConnectionId: existing });
          return existing;
        }
        // Older versions kept one connection for all tabs. The first tab opened
        // after the update takes it over, so AI Lab keeps the profile id it saved.
        const owned = new Set(Object.values(connectionByTabId));
        const adopted =
          activeConnectionId && connections[activeConnectionId] && !owned.has(activeConnectionId)
            ? activeConnectionId
            : null;
        const id = adopted ?? createConnection();
        set((s) => ({ connectionByTabId: { ...s.connectionByTabId, [tabId]: id } }));
        return id;
      },

      cleanupConnectionForTab: (tabId) => {
        const id = get().connectionByTabId[tabId];
        if (id) get().removeConnection(id);
      },

      takeLegacyRoots: (id) => {
        const connection = get().connections[id];
        if (!connection?.roots) return undefined;
        const { roots, ...rest } = connection;
        set((s) => ({ connections: { ...s.connections, [id]: rest } }));
        return roots;
      },

      setUrl: (id, url) =>
        set((s) => {
          const c = s.connections[id];
          if (!c) return s;
          return { connections: { ...s.connections, [id]: { ...c, url } } };
        }),

      setTransport: (id, t) =>
        set((s) => {
          const c = s.connections[id];
          if (!c) return s;
          return { connections: { ...s.connections, [id]: { ...c, transport: t } } };
        }),

      setHeaders: (id, headers) =>
        set((s) => {
          const c = s.connections[id];
          if (!c) return s;
          return { connections: { ...s.connections, [id]: { ...c, headers } } };
        }),

      setStatus: (id, status, error) =>
        set((s) => {
          const c = s.connections[id];
          if (!c) return s;
          return {
            connections: {
              ...s.connections,
              [id]: { ...c, status, ...(error !== undefined ? { lastError: error } : {}) },
            },
          };
        }),

      setCapabilities: (id, caps) =>
        set((s) => {
          const c = s.connections[id];
          if (!c) return s;
          return { connections: { ...s.connections, [id]: { ...c, capabilities: caps } } };
        }),

      resetConnectionSession: (id) =>
        set((s) => {
          const c = s.connections[id];
          if (!c) return s;
          const { lastError: _lastError, ...connection } = c;
          return {
            connections: {
              ...s.connections,
              [id]: {
                ...connection,
                status: 'disconnected',
                capabilities: null,
              },
            },
          };
        }),

      appendLog: (id, entry) =>
        set((s) => {
          const c = s.connections[id];
          if (!c) return s;
          const next: McpInvocationLog = {
            id: uuidv4(),
            timestamp: Date.now(),
            method: entry.method,
            ...(entry.params !== undefined ? { params: entry.params } : {}),
            ...(entry.outputSchema !== undefined ? { outputSchema: entry.outputSchema } : {}),
            ...(entry.result !== undefined ? { result: entry.result } : {}),
            ...(entry.error !== undefined ? { error: entry.error } : {}),
            ...(entry.jsonRpcError !== undefined ? { jsonRpcError: entry.jsonRpcError } : {}),
            ...(entry.cancelled ? { cancelled: true } : {}),
            ...(entry.warning ? { warning: entry.warning } : {}),
            durationMs: entry.durationMs,
          };
          const [previousHead, ...older] = c.log;
          let log = previousHead ? [next, compactLogResult(previousHead), ...older] : [next];
          if (log.length > MAX_LOG) log = log.slice(0, MAX_LOG);
          return { connections: { ...s.connections, [id]: { ...c, log } } };
        }),

      clearLog: (id) =>
        set((s) => {
          const c = s.connections[id];
          if (!c) return s;
          return { connections: { ...s.connections, [id]: { ...c, log: [] } } };
        }),

      appendStderr: (id, text) =>
        set((s) => {
          const c = s.connections[id];
          if (!c || text.length === 0) return s;
          const stderr = `${c.stderr ?? ''}${text}`.slice(-MAX_STDERR_CHARS);
          return { connections: { ...s.connections, [id]: { ...c, stderr } } };
        }),

      clearStderr: (id) =>
        set((s) => {
          const c = s.connections[id];
          if (!c?.stderr) return s;
          const { stderr: _stderr, ...rest } = c;
          return { connections: { ...s.connections, [id]: rest } };
        }),

      getActive: () => {
        const { connections, activeConnectionId } = get();
        return activeConnectionId ? (connections[activeConnectionId] ?? null) : null;
      },
    }),
    createPersistedStore<McpState>({
      store: 'mcpConnections',
      persistName: 'mcp-storage',
      version: 2,
      steps: [
        {
          // #928: blobs written before #896 redaction reached partialize (web only).
          name: 'redact-web-credentials',
          fromVersion: 1,
          apply: (state) => ({ state: scrubPersistedConnections(state, redactMcpCredentials) }),
        },
      ],
      partialize: (state) => ({
        connections: Object.fromEntries(
          Object.entries(state.connections).map(([id, { stderr: _stderr, ...c }]) => [
            id,
            {
              // #896: the browser's IndexedDB is unencrypted — never persist
              // credential-bearing header values there (re-entered after reload).
              ...(isElectron() ? c : redactMcpCredentials(c)),
              status: 'disconnected' as const,
              capabilities: null,
              log: [],
            },
          ])
        ),
        activeConnectionId: state.activeConnectionId,
        connectionByTabId: state.connectionByTabId,
      }),
    })
  )
);
