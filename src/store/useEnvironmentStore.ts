import { expandVariablesInOrder } from '@shared/variables/resolver';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { dexieStorageAdapters } from '@/lib/shared/dexie-storage';
import { applyDynamicVariables } from '@/lib/shared/dynamicVariables';
import { holdNewerRow } from '@/lib/shared/persistence/newerVersionGuard';
import { saveRejectedSideRow } from '@/lib/shared/persistence/sideRows';
import { isValidEnvironment } from '@/lib/shared/store-validators';
import { secretVariableNames } from '@/lib/shared/variableScopes';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { Environment, KeyValue, ScopedVariable } from '@/types';

interface EnvironmentState {
  environments: Environment[];
  activeEnvironmentId: string | null;

  // Actions
  addEnvironment: (environment: Environment) => void;
  updateEnvironment: (id: string, updates: Partial<Environment>) => void;
  /** Returns `false` (and removes nothing) while the environment still owns sub-environments. */
  removeEnvironment: (id: string) => boolean;
  /**
   * Remove every environment a collection owns (base and children together),
   * clearing the active selection when it was one of them. Returns the removed
   * environments so a caller can restore them.
   */
  removeEnvironmentsByCollectionId: (collectionId: string) => Environment[];
  setActiveEnvironment: (id: string | null) => void;
  addVariable: (environmentId: string, variable: KeyValue) => void;
  updateVariable: (environmentId: string, variableId: string, updates: Partial<KeyValue>) => void;
  removeVariable: (environmentId: string, variableId: string) => void;
  getActiveEnvironment: () => Environment | null;
  getActiveEnvironmentChain: () => Environment[];
  /**
   * The store pass: the active environment chain (sub-environment over its
   * base), then workspace globals, then dynamics. A collection-scoped
   * environment answers only for its own collection: `collectionId` names the
   * request's collection (`null` for none); omitted, it is the active tab's.
   */
  resolveVariables: (text: string, scope?: { collectionId: string | null }) => string;
  createNewEnvironment: (
    name: string,
    scope?: Pick<Environment, 'collectionId' | 'parentId'>
  ) => Environment;
}

const environmentStorage = dexieStorageAdapters.environments();

/** Persisted schema version: `persist`, the newer-row guard and side rows read it. */
const ENVIRONMENT_STORE_VERSION = 3;

/**
 * Prefix of the side rows holding environments rejected on rehydration, in the
 * store's own table with the same protection as the live row (encrypted where
 * the live row is). One row per distinct set of rejects (content-addressed,
 * capped; see persistence/sideRows), so a later rejection never overwrites an
 * earlier backup; `__invalid-` marks it as a quarantine row for backup counts.
 */
const INVALID_ENVIRONMENTS_PREFIX = 'environment-storage__invalid-';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Rehydration gate: keep the persisted environments that pass the schema and
 * set the rest aside instead of letting a malformed row reach the resolver.
 * zustand only calls `migrate` on a version mismatch, so this runs from
 * `merge`, on every hydration. Rejected rows go to a side row of the store's
 * own table (not the plaintext quarantine in `metadata`): environment values
 * can be secrets.
 */
function keepValidEnvironments(environments: readonly unknown[]): Environment[] {
  const valid = environments.filter(isValidEnvironment);
  const invalid = environments.filter((environment) => !isValidEnvironment(environment));
  if (invalid.length > 0) {
    console.error(
      `[environment-storage] set aside ${invalid.length} environment(s) that failed validation`
    );
    void saveRejectedSideRow('environments', INVALID_ENVIRONMENTS_PREFIX, {
      state: { environments: invalid },
      version: ENVIRONMENT_STORE_VERSION,
    });
  }
  return valid;
}

/** The collection that owns the active tab's saved request, if any. */
/**
 * One row per key across the environment chain (base first, then the
 * sub-environment): the sub-environment's row wins, at the position the key
 * was first seen — the same slots and winners as `buildValueMap`, so the store
 * walk never lets an overridden base value answer a token.
 */
function winningEnvironmentRows(chain: readonly Environment[]): ScopedVariable[] {
  const rows = new Map<string, ScopedVariable>();
  for (const environment of chain) {
    for (const variable of environment.variables) {
      const key = variable.key?.trim();
      if (!variable.enabled || !key) continue;
      rows.set(key, { ...variable, key });
    }
  }
  return [...rows.values()];
}

function activeTabCollectionId(): string | null {
  const savedRequestId = useRequestStore.getState().getActiveTab()?.savedRequestId;
  if (!savedRequestId) return null;
  return useCollectionStore.getState().getCollectionByItemId(savedRequestId)?.id ?? null;
}

export const useEnvironmentStore = create<EnvironmentState>()(
  persist(
    (set, get) => ({
      environments: [],
      activeEnvironmentId: null,

      addEnvironment: (environment) =>
        set((state) => ({
          environments: [...state.environments, environment],
        })),

      updateEnvironment: (id, updates) =>
        set((state) => ({
          environments: state.environments.map((env) =>
            env.id === id ? { ...env, ...updates } : env
          ),
        })),

      removeEnvironment: (id) => {
        if (get().environments.some((environment) => environment.parentId === id)) return false;
        set((state) => ({
          environments: state.environments.filter((env) => env.id !== id),
          activeEnvironmentId: state.activeEnvironmentId === id ? null : state.activeEnvironmentId,
        }));
        return true;
      },

      removeEnvironmentsByCollectionId: (collectionId) => {
        const removed = get().environments.filter((env) => env.collectionId === collectionId);
        if (removed.length === 0) return removed;
        const removedIds = new Set(removed.map((env) => env.id));
        set((state) => ({
          environments: state.environments.filter((env) => !removedIds.has(env.id)),
          activeEnvironmentId:
            state.activeEnvironmentId && removedIds.has(state.activeEnvironmentId)
              ? null
              : state.activeEnvironmentId,
        }));
        return removed;
      },

      setActiveEnvironment: (id) => set({ activeEnvironmentId: id }),

      addVariable: (environmentId, variable) =>
        set((state) => ({
          environments: state.environments.map((env) =>
            env.id === environmentId ? { ...env, variables: [...env.variables, variable] } : env
          ),
        })),

      updateVariable: (environmentId, variableId, updates) =>
        set((state) => ({
          environments: state.environments.map((env) =>
            env.id === environmentId
              ? {
                  ...env,
                  variables: env.variables.map((v) =>
                    v.id === variableId ? { ...v, ...updates } : v
                  ),
                }
              : env
          ),
        })),

      removeVariable: (environmentId, variableId) =>
        set((state) => ({
          environments: state.environments.map((env) =>
            env.id === environmentId
              ? {
                  ...env,
                  variables: env.variables.filter((v) => v.id !== variableId),
                }
              : env
          ),
        })),

      getActiveEnvironment: () => {
        const state = get();
        if (!state.activeEnvironmentId) return null;
        return state.environments.find((env) => env.id === state.activeEnvironmentId) || null;
      },

      getActiveEnvironmentChain: () => {
        const state = get();
        const active = state.activeEnvironmentId
          ? state.environments.find((environment) => environment.id === state.activeEnvironmentId)
          : undefined;
        if (!active) return [];
        if (!active.parentId) return [active];
        const parent = state.environments.find((environment) => environment.id === active.parentId);
        // Malformed persisted data never receives a partial inheritance chain.
        return parent && parent.collectionId === active.collectionId ? [parent, active] : [active];
      },

      resolveVariables: (text, scope) => {
        // No `{{token}}` anywhere — nothing to substitute (env, globals, or
        // dynamics all require braces), so skip the scan entirely. This is the
        // common case for most fields on the per-field send hot path.
        if (!text.includes('{{')) return text;

        // Environment variables in definition order, then workspace globals for
        // whatever tokens are still present, so an env var with the same name wins.
        // Going through here gives every caller of resolveVariables — SSE / WebSocket
        // / Socket.IO / MCP / gRPC / workflows / the HTTP second pass — globals parity
        // for free. Built-in dynamics (Postman-name compatible) expand once at the
        // very end, so a helper in a value is never generated twice.
        const collectionId = scope === undefined ? activeTabCollectionId() : scope.collectionId;
        const enabled = winningEnvironmentRows(
          get()
            .getActiveEnvironmentChain()
            .filter(
              (environment) =>
                environment.collectionId === undefined || environment.collectionId === collectionId
            )
        );
        // A secret answers only a token written in `text`. One reached through a
        // value stays literal here; the send path refuses it (resolveRequestScope).
        const secret = new Set(secretVariableNames(enabled));
        const afterEnv = expandVariablesInOrder(
          text,
          enabled.map((v) => [v.key, v.value] as const),
          secret.size > 0 ? { directOnly: (name) => secret.has(name) } : {}
        );
        return applyDynamicVariables(
          expandVariablesInOrder(afterEnv, Object.entries(useGlobalsStore.getState().vars))
        );
      },

      createNewEnvironment: (name, scope) => ({
        id: uuidv4(),
        name,
        variables: [],
        ...(scope?.collectionId !== undefined ? { collectionId: scope.collectionId } : {}),
        ...(scope?.parentId !== undefined ? { parentId: scope.parentId } : {}),
      }),
    }),
    {
      name: 'environment-storage',
      version: ENVIRONMENT_STORE_VERSION,
      storage: environmentStorage,
      migrate: (persistedState, version) => {
        if (
          holdNewerRow('environments', 'environment-storage', version, ENVIRONMENT_STORE_VERSION)
        ) {
          return persistedState as EnvironmentState;
        }
        const state = persistedState as Partial<EnvironmentState> | null;
        const environments: unknown = state?.environments;
        if (!state || !Array.isArray(environments)) return state as EnvironmentState;
        // Persisted data is unvalidated here. A malformed environment passes
        // through untouched so `merge` (keepValidEnvironments) sets it aside,
        // instead of throwing and resetting the whole store to defaults.
        return {
          ...state,
          environments: environments.map((environment: unknown) =>
            isRecord(environment) && Array.isArray(environment.variables)
              ? {
                  ...environment,
                  variables: environment.variables.map((variable: unknown) =>
                    isRecord(variable) ? { ...variable } : variable
                  ),
                }
              : environment
          ),
        } as EnvironmentState;
      },
      merge: (persistedState, currentState) => {
        if (!persistedState || typeof persistedState !== 'object') return currentState;
        const persisted: Partial<EnvironmentState> = persistedState;
        const environments: unknown = persisted.environments;
        return {
          ...currentState,
          ...persisted,
          environments: Array.isArray(environments)
            ? keepValidEnvironments(environments)
            : currentState.environments,
        };
      },
      onRehydrateStorage: () => (state, error) => {
        if (error) {
          console.error('Environment store rehydration failed:', error);
        }
        if (state) {
          console.debug('Environment store rehydrated from Dexie successfully');
        }
      },
    }
  )
);
