/**
 * Values set by `runtime` response variables, kept in memory until the app is
 * closed so the next send can use them. Never persisted: they are usually tokens.
 *
 * Kept per collection AND active environment, so a token fetched from staging is
 * not sent to production after switching environment. Requests that are not
 * saved in a collection share one set.
 */
import { create } from 'zustand';

interface RuntimeVariablesState {
  byScope: Record<string, Record<string, string>>;
  write: (scopeKey: string, values: Readonly<Record<string, string>>) => void;
  clear: (scopeKey: string) => void;
}

export function runtimeVariablesKey(
  collectionId: string | null | undefined,
  environmentId: string | null | undefined
): string {
  return JSON.stringify([collectionId ?? null, environmentId ?? null]);
}

export const useRuntimeVariablesStore = create<RuntimeVariablesState>()((set) => ({
  byScope: {},
  write: (scopeKey, values) =>
    set((state) => ({
      byScope: { ...state.byScope, [scopeKey]: { ...state.byScope[scopeKey], ...values } },
    })),
  clear: (scopeKey) =>
    set((state) => {
      const { [scopeKey]: _removed, ...rest } = state.byScope;
      return { byScope: rest };
    }),
}));
