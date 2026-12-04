import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { IntrospectionOptions } from '@/features/graphql/lib/introspection';
import { introspectSchema } from '@/features/graphql/lib/introspection';
import type { IntrospectionResult } from '@/features/graphql/types';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';

/**
 * Cache key for an endpoint URL. A URL with `{{vars}}` resolves differently per
 * environment, so the key carries a hash of the resolved URL (never the
 * resolved text itself: it may hold a secret and the cache is persisted).
 * Plain URLs keep their own text as the key; dynamic (`{{$…}}`) tokens change on
 * every resolve, so they stay keyed by the raw URL.
 */
export function schemaCacheKey(url: string): string {
  if (!url.includes('{{') || url.includes('{{$')) return url;
  let resolved: string;
  try {
    resolved = useEnvironmentStore.getState().resolveVariables(url);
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

export const useGraphQLSchemaStore = create<GraphQLSchemaState>()(
  persist(
    (set, get) => ({
      schemas: {},
      errors: {},
      activeEndpoint: null,
      loading: {},

      fetchSchema: async (endpoint, { force = false, ...options } = {}) => {
        const key = schemaCacheKey(endpoint);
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

        // Set loading state
        set((state) => ({
          loading: { ...state.loading, [key]: true },
        }));

        const settle = (result: IntrospectionResult): IntrospectionResult => {
          set((state) => {
            const { [key]: _drop, ...restErrors } = state.errors;
            return {
              ...(result.success
                ? { schemas: { ...state.schemas, [key]: result }, errors: restErrors }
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
        // Only persist schemas, not loading state
        schemas: state.schemas,
        activeEndpoint: state.activeEndpoint,
      }),
    })
  )
);
