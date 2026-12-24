import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { type PersistOptions, persist } from 'zustand/middleware';
import { sanitizeConsoleEntry, sanitizeConsoleFrame } from '@/lib/shared/console-sanitization';
import { debouncedStorage } from '@/lib/shared/debouncedStorage';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { ConsoleEntrySchema } from '@/lib/shared/store-validators';
import { truncateForPersist as truncate } from '@/lib/shared/utils';
import type { Response as ApiResponse, BodyType, GrpcMethodType, HttpRequest } from '@/types';

export {
  CONSOLE_PROTOCOL_ACTIONS,
  diskEntryToHttpRequest,
  entryToCodeForm,
  entryToCodeRequest,
  entryToCurl,
  entryToGraphqlRequest,
  entryToGrpcRequest,
  entryToHttpRequest,
  getConsoleEntryActions,
  isHttpExportCompatible,
} from './consoleDrafts';

export type ConsoleProtocol =
  'http' | 'grpc' | 'graphql' | 'mcp' | 'sse' | 'websocket' | 'kafka' | 'mqtt' | 'socketio';

export type ConsoleStatusFilter = 'all' | '2xx' | '3xx' | '4xx' | '5xx' | 'errored';

export interface ConsoleLog {
  type: 'log' | 'error' | 'warn' | 'info';
  message: string;
  timestamp: number;
}

export interface ConsoleTest {
  name: string;
  passed: boolean;
  error?: string;
}

export interface ConsoleFormField {
  name: string;
  value: string;
  fileName?: string;
}

export interface ConsoleEntry {
  id: string;
  timestamp: number;
  protocol?: ConsoleProtocol;
  request: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: string;
    /** Editor body type, so a form or binary body reopens as what it was. */
    bodyType?: BodyType;
    /** Multipart fields. A file part keeps its name only, never its bytes. */
    formData?: ConsoleFormField[];
  };
  /**
   * `request.url` with `{{variables}}` substituted, i.e. what actually went
   * out on the wire — display/copy (cURL, headers Host) should prefer this.
   * Console evidence never restores a credential-bearing template. Native
   * drafts use this sanitized wire URL instead. Absent for non-HTTP protocols
   * and for entries that predate this field.
   */
  resolvedUrl?: string;
  response: ApiResponse;
  scriptLogs?: ConsoleLog[];
  tests?: ConsoleTest[];
  /** Bytes sent on the wire (body + headers), when measurable. */
  requestSize?: number;
  /** Pinned entries survive preserve-on-send clears and trimming. */
  pinned?: boolean;
  /** Set when the response body exceeded LIVE_BODY_LIMIT and was cut at capture. */
  bodyTruncated?: boolean;
  /** Collection-run provenance — set when this entry was produced by the runner. */
  runId?: string;
  runLabel?: string;
  iteration?: number;
  /** Original producer and safe source correlation; never contains credentials. */
  source?: { protocol: ConsoleProtocol; connectionId?: string };
  /** A sanitized, non-executing protocol-native editor draft. */
  nativeDraft?: ConsoleNativeDraft;
}

export type ConsoleNativeDraft =
  | {
      kind: 'http';
      credentialsOmitted: true;
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
    }
  | {
      kind: 'graphql';
      credentialsOmitted: true;
      url: string;
      headers: Record<string, string>;
      query: string;
      variables: string;
      operationName?: string;
    }
  | {
      kind: 'grpc';
      credentialsOmitted: true;
      url: string;
      service: string;
      method: string;
      message: string;
      metadata: Record<string, string>;
      /** Absent on entries captured before streams had a draft: those are unary. */
      methodType?: GrpcMethodType;
    }
  | {
      kind: 'mcp';
      credentialsOmitted: true;
      url: string;
      transport: 'streamable-http' | 'http-sse' | 'stdio';
      headers: Record<string, string>;
      method?: string;
      params?: string;
    };

export type FrameProtocol =
  'websocket' | 'socketio' | 'kafka' | 'mqtt' | 'sse' | 'grpc' | 'graphql';
export type FrameDirection = 'in' | 'out' | 'system';

export interface ConsoleFrame {
  id: string;
  timestamp: number;
  protocol: FrameProtocol;
  direction: FrameDirection;
  /** Connection or session identifier so frames from concurrent connections don't blur together. */
  connectionId?: string;
  /** Protocol-specific label (event name for Socket.IO, topic for Kafka, ws subprotocol/system tag for WS). */
  label?: string;
  /** Payload as a text preview — binary frames are pre-stringified by the caller. */
  payload: string;
  /** Optional payload byte size when known (so the UI can show "1.2 KB" without re-measuring). */
  bytes?: number;
}

// Live in-memory cap (entries kept while the app runs).
const MAX_ENTRIES = 100;
// How many of those entries to persist across reloads. Smaller window keeps
// IndexedDB writes cheap and rehydration fast — users rarely scroll past ~20.
const PERSIST_ENTRY_LIMIT = 50;
// Max bytes per persisted script-log message. Test scripts can dump huge
// objects; truncating before persist keeps the persisted blob bounded.
const PERSIST_LOG_MESSAGE_LIMIT = 4 * 1024;
// Max bytes per persisted response body. The live entry keeps the full body
// in memory for the session; we only trim what crosses the rehydrate boundary.
const PERSIST_BODY_LIMIT = 64 * 1024;
// Frames buffer — chattier than HTTP entries, so a larger window in memory.
// Frames are *not* persisted: a busy WebSocket can push 100+ msg/sec, and
// flushing each through IndexedDB encrypt-and-write thrashes the main thread
// for marginal value (frames matter while debugging a live connection;
// surviving reload is rarely useful and not worth the write storm).
const MAX_FRAMES = 500;
// Per-frame payload cap. MAX_FRAMES bounds the count but not the bytes — 500
// frames of large SSE events (an LLM streaming completion is the canonical
// case) could otherwise retain tens of MB for the session. The frame's
// `bytes` field still records the true size, so the UI shows real numbers
// even when the preview is cut.
const FRAME_PAYLOAD_LIMIT = 64 * 1024;
// In-memory cap per captured body. A pathological 100 MB response would
// otherwise sit in RAM for the whole session (×100 entries). 5 MB keeps
// Expand/Compare/inspect workflows intact for any realistic payload while bounding the
// worst case; persist trims further (PERSIST_BODY_LIMIT) at the reload
// boundary. Entries cut here carry `bodyTruncated` so the UI can say so.
const LIVE_BODY_LIMIT = 5 * 1024 * 1024;

/**
 * Masking secrets in a 50 MB response takes seconds and only the first
 * LIVE_BODY_LIMIT of it is kept. The margin lets a token that crosses that cut
 * be seen whole, so it is masked and not left as half a token.
 */
const REDACTION_MARGIN = 64 * 1024;

export type ConsoleTabId = 'network' | 'scripts' | 'frames' | 'timeline' | 'disk';

interface ConsoleState {
  entries: ConsoleEntry[];
  frames: ConsoleFrame[];
  selectedEntryId: string | null;
  isExpanded: boolean;
  panelHeight: number;
  activeTab: ConsoleTabId;
  searchFilter: string;
  statusFilter: ConsoleStatusFilter;
  protocolFilter: ConsoleProtocol | 'all';
  /** Run id from the collection runner (or 'all'). Lives in the store so the
   *  export menu and any other consumer outside NetworkTab can read the
   *  currently-applied filter set without prop-drilling. */
  runFilter: string;
  preserveOnSend: boolean;
  /** Pause switch — when false, addEntry/addFrame(s) are no-ops so the user
   *  can freeze the console while inspecting bursty traffic. */
  captureEnabled: boolean;

  // Actions
  addEntry: (entry: Omit<ConsoleEntry, 'id'>) => void;
  clearEntries: () => void;
  removeEntry: (id: string) => void;
  togglePin: (id: string) => void;
  addFrame: (frame: Omit<ConsoleFrame, 'id'>) => void;
  /** Batch append — one store update for many frames (high-throughput streams). */
  addFrames: (frames: Array<Omit<ConsoleFrame, 'id'>>) => void;
  clearFrames: () => void;
  /** Drop one entry's captured script logs and test results; the entry stays. */
  clearScriptOutput: (id: string) => void;
  selectEntry: (id: string | null) => void;
  setExpanded: (expanded: boolean) => void;
  setPanelHeight: (height: number) => void;
  setActiveTab: (tab: ConsoleTabId) => void;
  setSearchFilter: (filter: string) => void;
  setStatusFilter: (filter: ConsoleStatusFilter) => void;
  setProtocolFilter: (filter: ConsoleProtocol | 'all') => void;
  setRunFilter: (filter: string) => void;
  setPreserveOnSend: (preserve: boolean) => void;
  setCaptureEnabled: (enabled: boolean) => void;
}

/**
 * Cap the entry list to MAX_ENTRIES while never evicting pinned entries.
 * Preserves order (newest first); pinned entries beyond the cap still survive.
 */
function capEntries(entries: ConsoleEntry[]): ConsoleEntry[] {
  if (entries.length <= MAX_ENTRIES) return entries;
  const pinned = entries.filter((e) => e.pinned);
  const unpinned = entries.filter((e) => !e.pinned);
  const room = Math.max(0, MAX_ENTRIES - pinned.length);
  const keptUnpinned = new Set(unpinned.slice(0, room));
  // Re-walk the original order so pinned + kept-unpinned stay interleaved as-is.
  return entries.filter((e) => e.pinned || keptUnpinned.has(e));
}

function truncateFields(fields: ConsoleFormField[], limit: number): ConsoleFormField[] {
  return fields.map((field) => ({ ...field, value: truncate(field.value, limit) }));
}

/**
 * Bound the in-memory footprint of a captured entry. Bodies over
 * LIVE_BODY_LIMIT are cut at capture time (with `bodyTruncated` set) so a
 * single pathological response can't pin tens of MB in RAM for the session.
 * The limit is measured in UTF-16 code units (string length), not bytes —
 * multi-byte text can occupy up to ~2× the nominal cap, which is fine here.
 */
function capLiveBody(
  captured: Omit<ConsoleEntry, 'id'>,
  responseLength: number
): Omit<ConsoleEntry, 'id'> {
  const fields = captured.request.formData;
  const fieldsOver = fields?.some((field) => field.value.length > LIVE_BODY_LIMIT) === true;
  const entry = fieldsOver
    ? {
        ...captured,
        bodyTruncated: true,
        request: { ...captured.request, formData: truncateFields(fields, LIVE_BODY_LIMIT) },
      }
    : captured;
  const requestOver = (entry.request.body?.length ?? 0) > LIVE_BODY_LIMIT;
  const responseOver =
    entry.response.body.length > LIVE_BODY_LIMIT ||
    responseLength > LIVE_BODY_LIMIT + REDACTION_MARGIN;
  if (!requestOver && !responseOver) return entry;
  return {
    ...entry,
    bodyTruncated: true,
    request: requestOver
      ? { ...entry.request, body: truncate(entry.request.body!, LIVE_BODY_LIMIT) }
      : entry.request,
    response: responseOver
      ? { ...entry.response, body: truncate(entry.response.body, LIVE_BODY_LIMIT, responseLength) }
      : entry.response,
  };
}

function cutForRedaction(entry: Omit<ConsoleEntry, 'id'>): Omit<ConsoleEntry, 'id'> {
  const { body } = entry.response;
  if (body.length <= LIVE_BODY_LIMIT + REDACTION_MARGIN) return entry;
  return {
    ...entry,
    response: { ...entry.response, body: body.slice(0, LIVE_BODY_LIMIT + REDACTION_MARGIN) },
  };
}

/**
 * The console watches sends; it must never fail one. An entry that can't be made
 * safe to show is left out, not stored as it is.
 */
function orNothing<T>(build: () => T): T | undefined {
  try {
    return build();
  } catch (error) {
    console.error('Console entry skipped:', error instanceof Error ? error.name : 'error');
    return undefined;
  }
}

/** Frame analogue of capLiveBody — bounds per-frame payload bytes at capture. */
function capFramePayload(frame: Omit<ConsoleFrame, 'id'>): Omit<ConsoleFrame, 'id'> {
  if (frame.payload.length <= FRAME_PAYLOAD_LIMIT) return frame;
  return { ...frame, payload: truncate(frame.payload, FRAME_PAYLOAD_LIMIT) };
}

function trimForPersist(entry: ConsoleEntry): ConsoleEntry {
  return {
    ...entry,
    request: {
      ...entry.request,
      ...(entry.request.body !== undefined && {
        body: truncate(entry.request.body, PERSIST_BODY_LIMIT),
      }),
      ...(entry.request.formData !== undefined && {
        formData: truncateFields(entry.request.formData, PERSIST_BODY_LIMIT),
      }),
    },
    response: {
      ...entry.response,
      body: truncate(entry.response.body, PERSIST_BODY_LIMIT),
    },
    ...(entry.scriptLogs && {
      scriptLogs: entry.scriptLogs.map((log) => ({
        ...log,
        message: truncate(log.message, PERSIST_LOG_MESSAGE_LIMIT),
      })),
    }),
  };
}

/**
 * Pick the entries to persist: every pinned entry (pins are never evicted in
 * memory by `capEntries`, so they must survive a reload too) plus the newest
 * unpinned entries up to PERSIST_ENTRY_LIMIT. Order is preserved.
 */
export function selectEntriesForPersist(entries: ConsoleEntry[]): ConsoleEntry[] {
  let unpinnedKept = 0;
  return entries.filter((e) => {
    if (e.pinned) return true;
    if (unpinnedKept >= PERSIST_ENTRY_LIMIT) return false;
    unpinnedKept++;
    return true;
  });
}

/**
 * Repair the hydrated slice inside `merge` so invalid entries are dropped via
 * a proper set. (Write debouncing goes through the descriptor's `wrapStorage`.)
 */
function withConsolePersistence(
  opts: PersistOptions<ConsoleState, unknown>
): PersistOptions<ConsoleState, unknown> {
  const baseMerge = opts.merge;
  return {
    ...opts,
    merge: (persistedState, currentState) => {
      const merged = baseMerge
        ? baseMerge(persistedState, currentState)
        : ({ ...currentState, ...(persistedState as object) } as ConsoleState);
      if (merged === currentState || !Array.isArray(merged.entries)) return merged;
      // Drop entries that fail schema validation rather than throwing —
      // a single corrupt record shouldn't poison the whole console.
      const valid: ConsoleEntry[] = [];
      for (const candidate of merged.entries) {
        const parsed = ConsoleEntrySchema.safeParse(candidate);
        if (parsed.success)
          valid.push({
            ...sanitizeConsoleEntry(parsed.data as ConsoleEntry),
            id: parsed.data.id,
          });
      }
      const selectedEntryId =
        merged.selectedEntryId && !valid.some((e) => e.id === merged.selectedEntryId)
          ? null
          : merged.selectedEntryId;
      return { ...merged, entries: valid, selectedEntryId };
    },
  };
}

export const useConsoleStore = create<ConsoleState>()(
  persist(
    (set) => ({
      entries: [],
      frames: [],
      selectedEntryId: null,
      isExpanded: false,
      panelHeight: 250,
      activeTab: 'network',
      searchFilter: '',
      statusFilter: 'all',
      protocolFilter: 'all',
      runFilter: 'all',
      preserveOnSend: true,
      captureEnabled: true,

      addEntry: (entry) =>
        set((state) => {
          if (!state.captureEnabled) return state;
          const safe = orNothing(() =>
            capLiveBody(sanitizeConsoleEntry(cutForRedaction(entry)), entry.response.body.length)
          );
          if (!safe) return state;
          const newEntry: ConsoleEntry = { ...safe, id: uuidv4() };
          // preserve-off still keeps pinned entries — pins are an explicit "keep this".
          const base = state.preserveOnSend ? state.entries : state.entries.filter((e) => e.pinned);
          const capped = capEntries([newEntry, ...base]);
          // With MAX_ENTRIES pinned entries, capEntries evicts the new entry
          // immediately — selecting it would dangle (detail pane finds nothing).
          const survived = capped.some((e) => e.id === newEntry.id);
          return {
            entries: capped,
            selectedEntryId: survived ? newEntry.id : state.selectedEntryId,
          };
        }),

      clearEntries: () =>
        set((state) => {
          const pinned = state.entries.filter((e) => e.pinned);
          return {
            entries: pinned,
            selectedEntryId: null,
          };
        }),

      removeEntry: (id) =>
        set((state) => ({
          entries: state.entries.filter((e) => e.id !== id),
          selectedEntryId: state.selectedEntryId === id ? null : state.selectedEntryId,
        })),

      togglePin: (id) =>
        set((state) => ({
          entries: state.entries.map((e) => (e.id === id ? { ...e, pinned: !e.pinned } : e)),
        })),

      addFrame: (frame) =>
        set((state) => {
          if (!state.captureEnabled) return state;
          const safe = orNothing(() => capFramePayload(sanitizeConsoleFrame(frame)));
          if (!safe) return state;
          const newFrame: ConsoleFrame = { ...safe, id: uuidv4() };
          // Frames append newest at the *end* — they're chronological logs,
          // not a stack of distinct requests. Tail trim when over cap.
          const next =
            state.frames.length >= MAX_FRAMES
              ? state.frames.slice(state.frames.length - (MAX_FRAMES - 1))
              : state.frames.slice();
          next.push(newFrame);
          return { frames: next };
        }),

      addFrames: (frames) =>
        set((state) => {
          if (!state.captureEnabled || frames.length === 0) return state;
          const incoming: ConsoleFrame[] = frames.flatMap((f) => {
            const safe = orNothing(() => capFramePayload(sanitizeConsoleFrame(f)));
            return safe ? [{ ...safe, id: uuidv4() }] : [];
          });
          const merged = state.frames.concat(incoming);
          const next =
            merged.length > MAX_FRAMES ? merged.slice(merged.length - MAX_FRAMES) : merged;
          return { frames: next };
        }),

      clearFrames: () => set({ frames: [] }),

      clearScriptOutput: (id) =>
        set((state) => ({
          entries: state.entries.map((entry) => {
            if (entry.id !== id) return entry;
            const { scriptLogs: _logs, tests: _tests, ...rest } = entry;
            return rest;
          }),
        })),

      selectEntry: (id) => set({ selectedEntryId: id }),

      setExpanded: (expanded) => set({ isExpanded: expanded }),

      setPanelHeight: (height) => set({ panelHeight: height }),

      setActiveTab: (tab: ConsoleTabId) => set({ activeTab: tab }),

      setSearchFilter: (filter) => set({ searchFilter: filter }),

      setStatusFilter: (filter) => set({ statusFilter: filter }),

      setProtocolFilter: (filter) => set({ protocolFilter: filter }),

      setRunFilter: (filter) => set({ runFilter: filter }),

      setPreserveOnSend: (preserve) => {
        // When toggling OFF, the next send clears prior entries (handled in
        // addEntry). Existing entries stay so the user doesn't lose context
        // mid-debug at the moment they flip the switch.
        set({ preserveOnSend: preserve });
      },

      setCaptureEnabled: (enabled) => set({ captureEnabled: enabled }),
    }),
    withConsolePersistence(
      createPersistedStore<ConsoleState>({
        store: 'console',
        persistName: 'console-storage',
        version: 1,
        steps: [],
        // Every streamed frame is a `set`, and each persist write re-serializes
        // (and on desktop re-encrypts) the whole blob — coalesce writes.
        wrapStorage: (storage) => debouncedStorage(storage, 400, 2000),
        partialize: (state) => ({
          isExpanded: state.isExpanded,
          panelHeight: state.panelHeight,
          activeTab: state.activeTab,
          searchFilter: state.searchFilter,
          statusFilter: state.statusFilter,
          protocolFilter: state.protocolFilter,
          // runFilter intentionally not persisted — run IDs are session-scoped.
          preserveOnSend: state.preserveOnSend,
          captureEnabled: state.captureEnabled,
          entries: selectEntriesForPersist(state.entries).map(trimForPersist),
        }),
      })
    )
  )
);

/** Estimate bytes sent on the wire: header lines + body. Cheap, good enough for a size column. */
export function estimateRequestSize(headers: Record<string, string>, body?: string): number {
  let bytes = 0;
  for (const [k, v] of Object.entries(headers)) {
    bytes += k.length + (v?.length ?? 0) + 4; // ": " + CRLF
  }
  if (body) bytes += new TextEncoder().encode(body).length;
  return bytes;
}

/** Optional provenance / metrics attached to a console entry. */
export interface ConsoleEntryExtra {
  requestSize?: number;
  runId?: string;
  runLabel?: string;
  iteration?: number;
  /** See `ConsoleEntry.resolvedUrl`. */
  resolvedUrl?: string;
  source?: ConsoleEntry['source'];
  /** The body as captured for display (see `captureRequestBody`); replaces `request.body.raw`. */
  body?: CapturedRequestBody;
}

export interface CapturedRequestBody {
  text?: string;
  type?: BodyType;
  formData?: ConsoleFormField[];
  /** Sent by the proxy for this body when the request names none itself. */
  contentType?: string;
}

/** What a collection run adds to an entry: its tags, and tests that include contract checks. */
export interface ConsoleRunContext {
  tags: Pick<ConsoleEntryExtra, 'runId' | 'runLabel' | 'iteration'>;
  tests: ConsoleTest[];
}

// Helper to create console entry from request/response
export function createConsoleEntry(
  request: HttpRequest,
  response: ApiResponse,
  sentHeaders: Record<string, string>,
  scriptLogs?: ConsoleLog[],
  tests?: ConsoleTest[],
  protocol: ConsoleProtocol = 'http',
  extra?: ConsoleEntryExtra
): Omit<ConsoleEntry, 'id'> {
  const captured = extra?.body;
  const body = captured
    ? captured.text
    : request.body.type !== 'none'
      ? request.body.raw
      : undefined;
  // Shown as sent. The draft leaves it out: the editor derives it from the body type.
  const headers =
    captured?.contentType && !Object.keys(sentHeaders).some((k) => /^content-type$/i.test(k))
      ? { ...sentHeaders, 'Content-Type': captured.contentType }
      : sentHeaders;
  const requestSize = extra?.requestSize ?? estimateRequestSize(headers, body);
  return {
    timestamp: Date.now(),
    protocol,
    request: {
      method: request.method,
      url: request.url,
      headers,
      ...(body !== undefined && { body }),
      ...(captured?.type !== undefined && { bodyType: captured.type }),
      ...(captured?.formData !== undefined && { formData: captured.formData }),
    },
    response,
    requestSize,
    ...(scriptLogs !== undefined && { scriptLogs }),
    ...(tests !== undefined && { tests }),
    ...(extra?.runId !== undefined && { runId: extra.runId }),
    ...(extra?.runLabel !== undefined && { runLabel: extra.runLabel }),
    ...(extra?.iteration !== undefined && { iteration: extra.iteration }),
    ...(extra?.resolvedUrl !== undefined && { resolvedUrl: extra.resolvedUrl }),
    source: extra?.source ?? { protocol },
    nativeDraft: {
      kind: 'http',
      credentialsOmitted: true,
      method: request.method,
      // A console draft is evidence of the wire target, never a restorable
      // credential-bearing template. Sanitization happens at addEntry.
      url: extra?.resolvedUrl ?? request.url,
      headers: sentHeaders,
      ...(body !== undefined && { body }),
    },
  };
}

/**
 * Generalized console-entry builder for non-HTTP-shaped protocols (gRPC,
 * GraphQL, MCP, …). `createConsoleEntry` above takes a full `HttpRequest`;
 * interactive sends of other protocols carry their own request shapes, so
 * this variant takes the wire-level facts directly. `method`/`url` are the
 * protocol's closest analogue (e.g. `Service/Method` + target for gRPC).
 */
export function createProtocolConsoleEntry(args: {
  protocol: ConsoleProtocol;
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  response: ApiResponse;
  scriptLogs?: ConsoleLog[];
  tests?: ConsoleTest[];
  extra?: ConsoleEntryExtra;
  nativeDraft?: ConsoleNativeDraft;
}): Omit<ConsoleEntry, 'id'> {
  const headers = args.headers ?? {};
  const requestSize = args.extra?.requestSize ?? estimateRequestSize(headers, args.body);
  return {
    timestamp: Date.now(),
    protocol: args.protocol,
    request: {
      method: args.method,
      url: args.url,
      headers,
      ...(args.body !== undefined && { body: args.body }),
    },
    response: args.response,
    requestSize,
    ...(args.scriptLogs !== undefined && { scriptLogs: args.scriptLogs }),
    ...(args.tests !== undefined && { tests: args.tests }),
    ...(args.extra?.runId !== undefined && { runId: args.extra.runId }),
    ...(args.extra?.runLabel !== undefined && { runLabel: args.extra.runLabel }),
    ...(args.extra?.iteration !== undefined && { iteration: args.extra.iteration }),
    ...(args.extra?.resolvedUrl !== undefined && { resolvedUrl: args.extra.resolvedUrl }),
    source: args.extra?.source ?? { protocol: args.protocol },
    ...(args.nativeDraft !== undefined && { nativeDraft: args.nativeDraft }),
  };
}
