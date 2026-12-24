import { redactUrlCredentialsForStorage } from '@shared/collections/postman/text-redaction';
import { MIN_SECRET_LITERAL_LENGTH } from '@shared/protocol/ai/redaction';
import { SECRET_FIELDS_BY_AUTH_BLOCK } from '@shared/secrets/auth-fields';
import { redactSecretKeyValues } from '@shared/secrets/key-value-redaction';
import { REQUEST_SECRET_SLOTS } from '@shared/secrets/request-secret-slots';
import { isSecretHandle, type SecretValue, unwrapSecret } from '@shared/secrets/secret-ref';
import { blankSecretSlots } from '@shared/secrets/secret-slot';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { buildSavedRequestVariableResolution } from '@/lib/shared/activeRequestScopes';
import { redactSetCookie } from '@/lib/shared/console-sanitization';
import { debouncedStorage } from '@/lib/shared/debouncedStorage';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { createRewriteAfterHydrate } from '@/lib/shared/persistence/rewriteAfterHydrate';
import {
  isPersistedRecord,
  mapPersistedArray,
  passthroughStep,
} from '@/lib/shared/persistence/steps';
import type { MigrationStep } from '@/lib/shared/persistence/types';
import { migrateAuthConfigToSecretRef } from '@/lib/shared/secretRef-migrations';
import { truncateForPersist } from '@/lib/shared/utils';
import type {
  GrpcSchemaSnapshot,
  HistoryItem,
  HistoryRequest,
  HistorySession,
  Request,
  Response,
} from '@/types';
import { toHistorySession } from './lib/historySession';
import { tabScopeItemId } from './lib/tabs';
import { useCollectionStore } from './useCollectionStore';
import { useEnvironmentStore } from './useEnvironmentStore';
import { useRequestStore } from './useRequestStore';
import { useSettingsStore } from './useSettingsStore';

interface HistoryState {
  history: HistoryItem[];
  favorites: string[]; // IDs of favorite history items
  pageSize: number;

  // Actions
  /** `session` summarises a streaming session (#904); it is redacted and bounded on write. */
  addHistoryItem: (
    request: HistoryRequest,
    response?: Response,
    resolvedUrl?: string,
    session?: HistorySession,
    /** The collection item it was sent from; found through the sending tab when omitted. */
    originItemId?: string
  ) => void;
  removeHistoryItem: (id: string) => void;
  clearHistory: () => void;
  toggleFavorite: (id: string) => void;
  getHistoryById: (id: string) => HistoryItem | undefined;
  setPageSize: (size: number) => void;

  // Computed
  getTotalPages: () => number;
  getPage: (page: number) => HistoryItem[];

  // Type-specific selectors
  getHttpHistory: () => HistoryItem[];
  getGrpcHistory: () => HistoryItem[];
  getRecentGrpcMethods: (
    limit?: number
  ) => Array<{ service: string; method: string; timestamp: number }>;
}

// Fallback cap for when settings have no value (e.g. pre-migration persisted
// state). Live cap is read from useSettingsStore.settings.maxHistoryItems.
const DEFAULT_MAX_HISTORY_ITEMS = 100;
const DEFAULT_PAGE_SIZE = 20;

/** Persisted schema version: `persist` and the newer-row guard both read it. */
const HISTORY_STORE_VERSION = 5;

/**
 * `merge` drops per-request client-cert key material on web / self-host, but
 * only in memory: a same-version row (e.g. a desktop backup restored on web)
 * would keep it on disk until the next send. One forced write follows.
 */
const rewriteAfterHydrate = createRewriteAfterHydrate();

/**
 * The request without its per-request client certificate (same object when it
 * has none). History never keeps one: the key material is a credential (#924),
 * and a keyless cert left behind would shadow the host / workspace certificate
 * when the entry is re-sent on desktop (the handler prefers a request-level
 * cert), so re-sending falls back to those instead.
 */
function withoutRequestClientCert<R extends HistoryRequest>(request: R): R {
  const settings = (request as { settings?: unknown }).settings;
  if (!settings || typeof settings !== 'object' || !('clientCert' in settings)) return request;
  const { clientCert: _dropped, ...rest } = settings as Record<string, unknown>;
  return { ...request, settings: rest };
}

/**
 * Largest uploaded gRPC schema (`.proto` text or uploaded descriptors) a
 * history entry keeps. An upload is the only schema a server without
 * reflection has, so re-opening the entry needs it to send; a larger one is
 * dropped like a reflection snapshot and the user re-uploads.
 */
export const HISTORY_GRPC_UPLOAD_LIMIT = 64 * 1024;

function keepsGrpcSchema(schema: GrpcSchemaSnapshot): boolean {
  if (schema.kind === 'proto') return schema.text.length <= HISTORY_GRPC_UPLOAD_LIMIT;
  // Unlabelled descriptors are a reflection snapshot (see isUploadedSchema).
  if (!schema.fileName) return false;
  return schema.descriptors.reduce((n, d) => n + d.length, 0) <= HISTORY_GRPC_UPLOAD_LIMIT;
}

/**
 * The request without its gRPC schema snapshot (same object when it keeps
 * it). History is one blob rewritten on every send, so a reflection snapshot
 * (tens of KB) on each of up to 100 entries is dropped: re-opening the entry
 * re-reflects (Discover), which writes a fresh snapshot to the tab. A small
 * upload is kept (see HISTORY_GRPC_UPLOAD_LIMIT).
 */
function withoutGrpcSchemaSnapshot<R extends HistoryRequest>(request: R): R {
  if (request.type !== 'grpc' || !request.schema || keepsGrpcSchema(request.schema)) {
    return request;
  }
  const { schema: _dropped, ...rest } = request;
  return rest as R;
}

/**
 * The entry as history stores it now (load-time scrub, rewritten once after
 * hydrate): no per-request client certificate and no oversized gRPC schema.
 * Same object when there was nothing to remove.
 */
function historyItemForStorage(item: HistoryItem): HistoryItem {
  const request = item.request;
  const scrubbed = withoutGrpcSchemaSnapshot(withoutRequestClientCert(request));
  // A session summary (#904) that is malformed or over its bounds is rebuilt or dropped.
  const session = item.session === undefined ? undefined : toHistorySession(item.session);
  if (scrubbed === request && session === item.session) return item;
  const { session: _old, ...rest } = item;
  return { ...rest, request: scrubbed, ...(session && { session }) };
}

/** An entry has a request object; history consumers read `item.request.type` unguarded. */
function hasRequest(item: unknown): item is HistoryItem {
  const request = (item as { request?: unknown } | null)?.request;
  return !!request && typeof request === 'object';
}

/**
 * Per-entry cap on the persisted response body (same as the console's
 * `PERSIST_BODY_LIMIT`). The whole history is one blob rewritten on every send,
 * so unbounded bodies times the entry cap would make each send rewrite
 * hundreds of MB.
 */
export const HISTORY_BODY_LIMIT = 64 * 1024;

/**
 * History is a log of what was sent, not an editing surface: an imported
 * GraphQL schema (up to 20 MB of SDL) stays on the tab / saved request and is
 * not copied into every history entry. Re-opening from history falls back to
 * the per-URL introspection cache. A gRPC reflection snapshot is dropped the
 * same way (see withoutGrpcSchemaSnapshot).
 */
/**
 * Every credential a request can hold is blanked before the entry is persisted
 * (#924): inline `Authorization` header, `?api_key=` query, gRPC metadata, URL
 * userinfo, credential-named form rows, and the structured `auth` block. In
 * `auth`, a SecretRef handle (desktop keychain, ADR-0007) is kept so re-opening
 * the entry keeps the credential attached; an inline value (bare string or
 * `{kind:'inline'}`, the only kind on web) is plaintext and is blanked.
 * The row / field is kept so the request shape survives; the user re-enters the value.
 */
export function toHistoryRequest<R extends HistoryRequest = Request>(request: R): R {
  const slim = withoutGrpcSchemaSnapshot(
    request.type === 'http' && request.graphqlSchema !== undefined
      ? (({ graphqlSchema: _omitted, ...rest }) => rest)(request)
      : request
  );
  // The per-request client certificate is dropped from history on every platform
  // (see withoutRequestClientCert). Saved collections and tabs keep it on
  // desktop; history is a log, not a copy of them.
  const withoutCertKey = withoutRequestClientCert(slim as HistoryRequest);
  const blanked = blankSecretSlots(REQUEST_SECRET_SLOTS, { ...withoutCertKey }) as Record<
    string,
    unknown
  >;
  const rows = restoreTemplateRows(slim as Record<string, unknown>, blanked);
  return restoreTemplateAuth(slim as Record<string, unknown>, rows) as unknown as R;
}

/**
 * {@link toHistoryRequest} that fails closed: if the scrub throws on a malformed
 * request, only its top-level scalars are kept (the URL with credentials
 * redacted) and the auth block is reset. Headers, params, body, settings
 * (client certificate) and every other structured field are dropped rather
 * than stored unscrubbed.
 */
export function toHistoryRequestSafely<R extends HistoryRequest = Request>(request: R): R {
  try {
    return toHistoryRequest(request);
  } catch {
    const safe: Record<string, unknown> = {};
    if (request && typeof request === 'object') {
      for (const key of Object.keys(request)) {
        try {
          const value: unknown = Reflect.get(request, key);
          if (
            typeof value === 'string' ||
            typeof value === 'number' ||
            typeof value === 'boolean'
          ) {
            safe[key] = value;
          }
        } catch {
          // An unreadable field is dropped.
        }
      }
    }
    if (typeof safe.url === 'string') safe.url = redactUrlCredentialsForStorage(safe.url);
    safe.auth = { type: 'none' };
    return safe as unknown as R;
  }
}

/**
 * A credential row whose value is only `{{var}}` references (optionally behind an
 * auth scheme word: `Bearer {{token}}`) holds no secret, and blanking it would
 * make "re-send from history" send an empty credential. The template is kept so
 * a re-send re-resolves it from whichever environment is active.
 */
const TEMPLATE_ONLY_VALUE =
  /^\s*(?:(?:Bearer|Basic|Token|Digest|ApiKey)\s+)?(?:\{\{(?!\s*\}\})[^{}\r\n]+\}\}\s*)+$/i;

const ROW_LIST_FIELDS = ['headers', 'params', 'pathVariables', 'metadata'] as const;

function restoreTemplateRows(
  original: Record<string, unknown>,
  blanked: Record<string, unknown>
): Record<string, unknown> {
  const out = blanked;
  for (const field of ROW_LIST_FIELDS) {
    const before = original[field];
    const after = blanked[field];
    if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) continue;
    out[field] = after.map((row, index) => {
      const orig = before[index] as { value?: unknown } | undefined;
      const cur = row as { value?: unknown };
      return cur.value === '' &&
        typeof orig?.value === 'string' &&
        TEMPLATE_ONLY_VALUE.test(orig.value)
        ? { ...(row as object), value: orig.value }
        : row;
    });
  }
  return out;
}

/**
 * Same rule as {@link restoreTemplateRows} for the `auth` block: an inline
 * secret that is only `{{var}}` references holds no plaintext, so it is kept
 * and a re-send re-resolves it.
 */
function restoreTemplateAuth(
  original: Record<string, unknown>,
  blanked: Record<string, unknown>
): Record<string, unknown> {
  const before = original.auth as Record<string, unknown> | undefined;
  const after = blanked.auth as Record<string, unknown> | undefined;
  if (!before || typeof before !== 'object' || !after || typeof after !== 'object') return blanked;
  let auth: Record<string, unknown> | undefined;
  for (const [block, fields] of Object.entries(SECRET_FIELDS_BY_AUTH_BLOCK)) {
    const origBlock = before[block] as Record<string, unknown> | undefined;
    const curBlock = after[block] as Record<string, unknown> | undefined;
    if (!origBlock || typeof origBlock !== 'object' || !curBlock || typeof curBlock !== 'object') {
      continue;
    }
    for (const field of fields) {
      const orig = origBlock[field] as SecretValue | undefined;
      if (orig === undefined || isSecretHandle(orig)) continue;
      const text = unwrapSecret(orig);
      if (!TEMPLATE_ONLY_VALUE.test(text)) continue;
      auth ??= { ...after };
      const nextBlock = { ...(auth[block] as Record<string, unknown>), [field]: orig };
      auth[block] = nextBlock;
    }
  }
  return auth ? { ...blanked, auth } : blanked;
}

/** Plaintext values of the active environment's secret variables (never SecretRef handles). */
function activeSecretValues(): string[] {
  const variables = useEnvironmentStore.getState().getActiveEnvironment()?.variables ?? [];
  return variables
    .filter(
      (v) =>
        v.enabled &&
        v.secret === true &&
        typeof v.value === 'string' &&
        v.value.length >= MIN_SECRET_LITERAL_LENGTH
    )
    .map((v) => v.value);
}

const isMaskableSecret = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= MIN_SECRET_LITERAL_LENGTH;

/**
 * The collection item whose scope the send of `request` used: its tab names one
 * (the active tab first); a send with no tab (runner) is the saved item.
 */
function scopeItemIdOf(request: HistoryRequest): string | undefined {
  const { tabs, activeTabId } = useRequestStore.getState();
  const tab =
    tabs.find((t) => t.id === activeTabId && t.request.id === request.id) ??
    tabs.find((t) => t.request.id === request.id);
  const itemId = tab ? tabScopeItemId(tab) : request.id;
  return itemId && useCollectionStore.getState().getCollectionByItemId(itemId) ? itemId : undefined;
}

/**
 * Plaintext values of every secret in the scope chain the send of `request`
 * resolved through: the environment chain (base and sub), the collection and
 * its ancestor folders, as `buildActiveRequestVariableResolution` gathers them
 * for the send, plus the active environment's own secret rows. A secret from a
 * parent environment, the collection or a folder that lands in the URL path or
 * under a harmless-looking query key is then masked too.
 */
function sendScopeSecretValues(itemId: string | undefined): string[] {
  const out = new Set(activeSecretValues());
  try {
    const { values, sendSecretNames } = buildSavedRequestVariableResolution(itemId);
    for (const name of sendSecretNames) {
      const value = values[name];
      if (isMaskableSecret(value)) out.add(value);
    }
  } catch {
    // Masking is best effort on top of the credential redaction; never fail the save.
  }
  return [...out];
}

/**
 * The URL a send resolved to, as stored: userinfo and credential-named query
 * values are blanked, and any resolved secret-variable value is masked even
 * under a harmless-looking key (`?sig=` is caught by name, `?x=<secret>` by value).
 */
export function toHistoryResolvedUrl(
  resolvedUrl: string,
  secretValues: readonly string[] = []
): string {
  let out = redactUrlCredentialsForStorage(resolvedUrl);
  for (const value of secretValues) {
    for (const form of new Set([value, encodeURIComponent(value)])) {
      if (form) out = out.split(form).join('[REDACTED]');
    }
  }
  return out;
}

/** Scrub one persisted entry (migration). Never throws: a bad entry is dropped to its safe parts. */
export function scrubHistoryItem(entry: HistoryItem): HistoryItem {
  try {
    return {
      ...entry,
      request: toHistoryRequestSafely(entry.request),
      ...(entry.response && { response: toHistoryResponse(entry.response) }),
      ...(typeof entry.resolvedUrl === 'string' && {
        resolvedUrl: toHistoryResolvedUrl(entry.resolvedUrl),
      }),
    };
  } catch {
    const { response: _r, resolvedUrl: _u, request, ...rest } = entry;
    return { ...rest, request: toHistoryRequestSafely(request) } as HistoryItem;
  }
}

/** Response headers and cookies carry session credentials (`Set-Cookie`, tokens). */
export function toHistoryResponse(response: Response): Response {
  const headers: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(response.headers ?? {})) {
    const redacted = redactSecretKeyValues([
      { key, value: Array.isArray(value) ? value.join(', ') : value },
    ]);
    headers[key] = redacted?.[0]?.value === '' && value !== '' ? '' : value;
  }
  // Truncating base64 would corrupt it: drop an oversized binary body instead.
  const oversizedBinary =
    response.bodyEncoding === 'base64' && response.body.length > HISTORY_BODY_LIMIT;
  const body = oversizedBinary ? '' : truncateForPersist(response.body ?? '', HISTORY_BODY_LIMIT);
  return {
    ...response,
    body,
    ...(oversizedBinary && { bodyNotice: 'Binary body omitted from history (too large).' }),
    headers,
    ...(response.setCookies && { setCookies: response.setCookies.map(redactSetCookie) }),
  };
}

/**
 * One step per version bump; each is total, so an upgrade never quarantines the
 * history. __tests__/storeUpgrades.test.ts hydrates a fixture of every released
 * version.
 */
export const historyMigrationSteps: MigrationStep[] = [
  // v1 rows lived in localStorage; the Dexie move kept the shape.
  passthroughStep(1, 'dexie-storage'),
  // v3: auth secrets widened to SecretValue (ADR-0007).
  {
    name: 'auth-secret-values',
    fromVersion: 2,
    apply: (state) => ({
      state: mapPersistedArray(state, 'history', (entry) => {
        const request = (entry as { request?: { auth?: unknown } } | null)?.request;
        if (!request || typeof request !== 'object' || !('auth' in request)) return entry;
        const auth = migrateAuthConfigToSecretRef(request.auth);
        if (!auth) return entry;
        return { ...(entry as HistoryItem), request: { ...request, auth } };
      }),
    }),
  },
  // v4 scrubbed entries persisted before write-time redaction (#924). The v5
  // scrub below supersedes it (it covers the same fields and more), so a v3 row
  // takes both in one pass there.
  passthroughStep(3, 'write-time-redaction'),
  // v5: also scrub inline auth secrets (handles kept). An entry without a
  // request object is dropped: nothing to scrub, and consumers dereference
  // `item.request`.
  {
    name: 'scrub-persisted-entries',
    fromVersion: 4,
    apply: (state) => {
      if (!isPersistedRecord(state) || !Array.isArray(state.history)) return { state };
      return {
        state: { ...state, history: state.history.filter(hasRequest).map(scrubHistoryItem) },
      };
    },
  },
];

export const useHistoryStore = create<HistoryState>()(
  persist(
    (set, get) => ({
      history: [],
      favorites: [],
      pageSize: DEFAULT_PAGE_SIZE,

      addHistoryItem: (request, response, resolvedUrl, session, originItemId) =>
        set((state) => {
          // Honour user preferences. Cross-store read is intentional — this
          // action is invoked imperatively from request executors, not from
          // React render code, so there is no subscription concern.
          const { settings } = useSettingsStore.getState();
          if (settings.autoSaveHistory === false) {
            return state;
          }
          const cap = Math.max(1, settings.maxHistoryItems ?? DEFAULT_MAX_HISTORY_ITEMS);

          const itemId = originItemId ?? scopeItemIdOf(request);
          const newItem: HistoryItem = {
            // A timestamp alone collides for two sends in one millisecond.
            id: `history-${uuidv4()}`,
            request: toHistoryRequestSafely(request),
            ...(response !== undefined && { response: toHistoryResponse(response) }),
            ...(resolvedUrl !== undefined && {
              resolvedUrl: toHistoryResolvedUrl(resolvedUrl, sendScopeSecretValues(itemId)),
            }),
            ...(session !== undefined &&
              (() => {
                const stored = toHistorySession(session, sendScopeSecretValues(itemId));
                return stored ? { session: stored } : {};
              })()),
            ...(itemId !== undefined && { originItemId: itemId }),
            timestamp: Date.now(),
          };

          // The cap evicts the oldest entries, but never a favorite.
          const favorites = new Set(state.favorites);
          const history = [newItem, ...state.history].filter(
            (item, index) => index < cap || favorites.has(item.id)
          );
          const kept = new Set(history.map((item) => item.id));
          return {
            history,
            favorites: state.favorites.filter((id) => kept.has(id)),
          };
        }),

      removeHistoryItem: (id) =>
        set((state) => ({
          history: state.history.filter((item) => item.id !== id),
          favorites: state.favorites.filter((favId) => favId !== id),
        })),

      clearHistory: () => set({ history: [], favorites: [] }),

      toggleFavorite: (id) =>
        set((state) => {
          const isFavorite = state.favorites.includes(id);
          return {
            favorites: isFavorite
              ? state.favorites.filter((favId) => favId !== id)
              : [...state.favorites, id],
          };
        }),

      getHistoryById: (id) => get().history.find((item) => item.id === id),

      setPageSize: (size) => set({ pageSize: size }),

      getTotalPages: () => {
        const { history, pageSize } = get();
        return Math.ceil(history.length / pageSize);
      },

      getPage: (page) => {
        const { history, pageSize } = get();
        return history.slice(page * pageSize, (page + 1) * pageSize);
      },

      getHttpHistory: () => {
        return get().history.filter((item) => item.request.type === 'http');
      },

      getGrpcHistory: () => {
        return get().history.filter((item) => item.request.type === 'grpc');
      },

      getRecentGrpcMethods: (limit = 10) => {
        const grpcHistory = get().history.filter((item) => item.request.type === 'grpc');

        // Create a map to deduplicate by service+method
        const methodMap = new Map<string, { service: string; method: string; timestamp: number }>();

        for (const item of grpcHistory) {
          if (item.request.type === 'grpc') {
            const key = `${item.request.service}/${item.request.method}`;
            if (!methodMap.has(key)) {
              methodMap.set(key, {
                service: item.request.service,
                method: item.request.method,
                timestamp: item.timestamp,
              });
            }
          }
        }

        // Convert to array and sort by timestamp
        return Array.from(methodMap.values())
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, limit);
      },
    }),
    createPersistedStore<HistoryState>({
      store: 'history',
      persistName: 'history-storage',
      version: HISTORY_STORE_VERSION,
      steps: historyMigrationSteps,
      // The row holds the whole history (up to several MB), so a burst of sends
      // becomes one write. The wrapper flushes when the page is hidden or closed.
      wrapStorage: (storage) => debouncedStorage(storage, 400, 2000),
      // Runs on every rehydrate (after `migrate` when the version changed), like
      // the collection / request-tab / settings stores.
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<HistoryState>;
        const merged = { ...currentState, ...persisted };
        if (!Array.isArray(merged.history)) return merged;
        const valid = merged.history.filter(hasRequest);
        if (valid.length !== merged.history.length) rewriteAfterHydrate.mark();
        const history = rewriteAfterHydrate.scrubEach(valid, historyItemForStorage);
        return { ...merged, history };
      },
      onRehydrate: (state) => {
        if (state) {
          console.debug('History store rehydrated from Dexie successfully');
          rewriteAfterHydrate.onHydrated(useHistoryStore);
        }
      },
      partialize: (state) => ({
        history: state.history,
        // A favorite whose entry is gone (removed, evicted by an older build) is dangling.
        favorites: state.favorites.filter((id) => state.history.some((item) => item.id === id)),
        pageSize: state.pageSize,
      }),
    })
  )
);
