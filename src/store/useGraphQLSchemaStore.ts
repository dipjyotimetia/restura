import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { IntrospectionOptions } from '@/features/graphql/lib/introspection';
import { introspectSchema } from '@/features/graphql/lib/introspection';
import type { GraphQLSchema, IntrospectionResult } from '@/features/graphql/types';
import { buildActiveRequestVariableResolution } from '@/lib/shared/activeRequestScopes';
import {
  createPersistedStore,
  syncPersistedStoreAcrossTabs,
} from '@/lib/shared/persistence/createPersistedStore';
import { isPersistedRecord } from '@/lib/shared/persistence/steps';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';

/**
 * Cache key for an endpoint URL. A URL with `{{vars}}` resolves differently per
 * environment, so the key carries a hash of the resolved URL (never the
 * resolved text itself: it may hold a secret and the cache is persisted).
 * Plain URLs keep their own text as the key; dynamic (`{{$…}}`) tokens change on
 * every resolve, so they stay keyed by the raw URL.
 *
 * `scope` pins the resolution to the owning request's collection (`null` for
 * none). `fetchSchema` passes it when given the tab (`tabId`), so a tab switch
 * during a slow introspection or a confirm dialog cannot file the result under
 * another tab's key. Omitted, the active tab's scope is used: the readers
 * (`useEffectiveGraphQLSchema`, the builder's loading flag, `getSchema` for
 * completion/diagnostics) only ever look up the active tab's URL.
 */
export function schemaCacheKey(url: string, scope?: { collectionId: string | null }): string {
  if (!url.includes('{{') || url.includes('{{$')) return url;
  let resolved: string;
  try {
    resolved = useEnvironmentStore.getState().resolveVariables(url, scope);
  } catch {
    return url;
  }
  if (resolved === url) return url;
  let h = 0x811c9dc5;
  for (let i = 0; i < resolved.length; i++) {
    h ^= resolved.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${url}#env:${(h >>> 0).toString(16)}`;
}

interface GraphQLSchemaState {
  // Cached schemas by endpoint URL
  schemas: Record<string, IntrospectionResult>;

  // Latest failed introspection per endpoint, kept apart from `schemas` so a
  // failed refresh never replaces the last good schema (not persisted).
  errors: Record<string, IntrospectionResult>;

  // Currently selected endpoint
  activeEndpoint: string | null;

  // Loading state per endpoint
  loading: Record<string, boolean>;

  // Actions
  /** `force` skips the cache (an explicit Refresh); otherwise a fresh entry is reused. */
  fetchSchema: (endpoint: string, options?: FetchSchemaOptions) => Promise<IntrospectionResult>;
  getSchema: (endpoint: string) => IntrospectionResult | null;
  clearSchema: (endpoint: string) => void;
  clearAllSchemas: () => void;
  setActiveEndpoint: (endpoint: string | null) => void;
  isLoading: (endpoint: string) => boolean;
}

export interface FetchSchemaOptions extends IntrospectionOptions {
  force?: boolean;
}

const CACHE_DURATION_MS = 60 * 60 * 1000;
const ERROR_CACHE_DURATION_MS = 5 * 60 * 1000;
/**
 * Most schemas kept (memory and the encrypted Dexie row). A large API's
 * introspection runs to megabytes and the whole map is re-encrypted on every
 * write, so the cache stays small: 20 covers the endpoints of a typical working
 * set (several environments of a few APIs), and an evicted entry is only one
 * re-introspection away.
 */
export const MAX_CACHED_SCHEMAS = 20;

/**
 * Keep the `MAX_CACHED_SCHEMAS` most recently fetched entries (and drop
 * malformed ones). Never prunes by age: the TTL only decides when `fetchSchema`
 * re-introspects, while `getSchema` / `useEffectiveGraphQLSchema` serve the last
 * good schema at any age (a failed or offline refresh keeps it). Returns the
 * input when nothing is dropped, so a no-op prune does not change state identity.
 */
export function pruneSchemaCache(
  schemas: Record<string, IntrospectionResult>
): Record<string, IntrospectionResult> {
  const live = Object.entries(schemas).filter(([, entry]) => typeof entry?.timestamp === 'number');
  live.sort(([, a], [, b]) => b.timestamp - a.timestamp);
  const kept = live.slice(0, MAX_CACHED_SCHEMAS);
  if (kept.length === Object.keys(schemas).length) return schemas;
  return Object.fromEntries(kept);
}

/**
 * The persisted form of an entry: `schema` is a projection of
 * `introspection.__schema` (see attemptIntrospection), so it is left out when
 * `introspection` is there and rebuilt on load. Entries from before
 * `introspection` existed keep their `schema`.
 */
function toPersistedEntry(entry: IntrospectionResult): IntrospectionResult {
  if (!entry.introspection) return entry;
  const { schema: _derived, ...rest } = entry;
  return rest as IntrospectionResult;
}

function fromPersistedEntry(entry: IntrospectionResult): IntrospectionResult {
  if (entry.schema || !entry.introspection?.__schema) return entry;
  const { queryType, mutationType, subscriptionType, types, directives } =
    entry.introspection.__schema;
  return {
    ...entry,
    schema: {
      queryType,
      mutationType,
      subscriptionType,
      types,
      directives,
    } as unknown as GraphQLSchema,
  };
}

/** Load-time pass over a persisted row: prune, then rebuild each `schema`. */
export function hydrateSchemaCache(schemas: unknown): Record<string, IntrospectionResult> {
  if (typeof schemas !== 'object' || schemas === null || Array.isArray(schemas)) return {};
  const pruned = pruneSchemaCache(schemas as Record<string, IntrospectionResult>);
  return Object.fromEntries(
    Object.entries(pruned).map(([key, entry]) => [key, fromPersistedEntry(entry)])
  );
}

/** Save-time pass: prune, then drop each derivable `schema`. */
export function persistedSchemaCache(
  schemas: Record<string, IntrospectionResult>
): Record<string, IntrospectionResult> {
  return Object.fromEntries(
    Object.entries(pruneSchemaCache(schemas)).map(([key, entry]) => [key, toPersistedEntry(entry)])
  );
}

export const useGraphQLSchemaStore = create<GraphQLSchemaState>()(
  persist(
    (set, get) => ({
      schemas: {},
      errors: {},
      activeEndpoint: null,
      loading: {},

      fetchSchema: async (endpoint, { force = false, ...options } = {}) => {
        const key = schemaCacheKey(
          endpoint,
          options.tabId === undefined
            ? undefined
            : { collectionId: buildActiveRequestVariableResolution(options.tabId).collectionId }
        );
        const cached = get().schemas[key];
        const cachedError = get().errors[key];
        if (!force) {
          if (cached?.success) {
            const age = Date.now() - cached.timestamp;
            if (age < CACHE_DURATION_MS) return cached;
          } else {
            const failure = cachedError ?? cached;
            if (failure && Date.now() - failure.timestamp < ERROR_CACHE_DURATION_MS) return failure;
          }
        }

        set((state) => ({
          loading: { ...state.loading, [key]: true },
        }));

        const settle = (result: IntrospectionResult): IntrospectionResult => {
          set((state) => {
            const { [key]: _drop, ...restErrors } = state.errors;
            return {
              ...(result.success
                ? {
                    schemas: pruneSchemaCache({ ...state.schemas, [key]: result }),
                    errors: restErrors,
                  }
                : { errors: { ...state.errors, [key]: result } }),
              loading: { ...state.loading, [key]: false },
            };
          });
          return result;
        };

        try {
          return settle(await introspectSchema(endpoint, options));
        } catch (error) {
          return settle({
            success: false,
            schema: null,
            error: error instanceof Error ? error.message : 'Unknown error',
            endpoint,
            timestamp: Date.now(),
          });
        }
      },

      getSchema: (endpoint) => {
        const key = schemaCacheKey(endpoint);
        return get().schemas[key] ?? get().errors[key] ?? null;
      },

      clearSchema: (endpoint) => {
        const key = schemaCacheKey(endpoint);
        set((state) => {
          const { [key]: _, ...rest } = state.schemas;
          const { [key]: __, ...restErrors } = state.errors;
          return { schemas: rest, errors: restErrors };
        });
      },

      clearAllSchemas: () => {
        set({ schemas: {}, errors: {} });
      },

      setActiveEndpoint: (endpoint) => {
        set({ activeEndpoint: endpoint });
      },

      isLoading: (endpoint) => {
        return get().loading[schemaCacheKey(endpoint)] || false;
      },
    }),
    createPersistedStore<GraphQLSchemaState>({
      store: 'graphqlSchemas',
      persistName: 'graphql-schema-storage',
      version: 1,
      steps: [],
      // Encrypted Dexie pipeline (DB v7 added the `graphqlSchemas` table).
      partialize: (state) => ({
        // Only persist schemas (pruned, without the derivable `schema`), not loading state
        schemas: persistedSchemaCache(state.schemas),
        activeEndpoint: state.activeEndpoint,
      }),
      // Every load prunes excess (never merely old) entries and rebuilds `schema` from
      // `introspection` before the row reaches the store. Rows written before
      // this (both forms, unpruned) are valid input, so no version bump.
      wrapStorage: (storage) => ({
        ...storage,
        getItem: async (name) => {
          const stored = await storage.getItem(name);
          if (!stored || !isPersistedRecord(stored.state)) return stored;
          return {
            ...stored,
            state: { ...stored.state, schemas: hydrateSchemaCache(stored.state.schemas) },
          };
        },
      }),
    })
  )
);

// Another tab's write to this row is re-read here instead of latching it stale.
syncPersistedStoreAcrossTabs(useGraphQLSchemaStore);
