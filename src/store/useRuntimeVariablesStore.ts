/**
 * Values set by `runtime` response variables, kept in memory until the app is
 * closed so the next send can use them. Never persisted: they are usually tokens.
 *
 * Kept per collection AND active environment, so a token fetched from staging is
 * not sent to production after switching environment. Requests that are not
 * saved in a collection share one set.
 */

import type { ScriptResult } from '@shared/scripts/script-executor-types';
import { create } from 'zustand';

interface RuntimeVariablesState {
  byScope: Record<string, Record<string, string>>;
  clear: (scopeKey: string) => void;
  /**
   * Keep what a finished send set. The last write wins: a value the send saved to
   * the environment or collection instead replaces the session's older one.
   */
  absorb: (
    target: {
      runtimeKey: string;
      environmentId?: string | undefined;
      collectionId?: string | undefined;
    },
    phases: { preRequest?: ScriptResult | undefined; test?: ScriptResult | undefined } | undefined
  ) => void;
}

export function runtimeVariablesKey(
  collectionId: string | null | undefined,
  environmentId: string | null | undefined
): string {
  return JSON.stringify([collectionId ?? null, environmentId ?? null]);
}

export const useRuntimeVariablesStore = create<RuntimeVariablesState>()((set) => ({
  byScope: {},
  clear: (scopeKey) =>
    set((state) => {
      const { [scopeKey]: _removed, ...rest } = state.byScope;
      return { byScope: rest };
    }),
  absorb: (target, phases) =>
    set((state) => {
      const values = { ...state.byScope[target.runtimeKey] };
      const before = JSON.stringify(values);
      for (const phase of [phases?.preRequest, phases?.test]) {
        const replaced = [
          ...(target.environmentId ? Object.keys(phase?.environmentMutations ?? {}) : []),
          ...(target.collectionId ? Object.keys(phase?.collectionMutations ?? {}) : []),
          ...(phase?.responseVariables ?? [])
            .filter((o) => o.set && o.scope === 'runtime')
            .map((o) => o.name),
        ];
        for (const name of replaced) delete values[name];
        Object.assign(values, phase?.runtimeWrites);
      }
      if (JSON.stringify(values) === before) return state;
      return { byScope: { ...state.byScope, [target.runtimeKey]: values } };
    }),
}));
