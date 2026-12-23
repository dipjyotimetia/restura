/**
 * Values set by `runtime` response variables, kept in memory until the app is
 * closed so the next send can use them. Never persisted: they are usually tokens.
 *
 * Kept per collection AND active environment, so a token fetched from staging is
 * not sent to production after switching environment. Requests that are not
 * saved in a collection share one set.
 */

import type { ScriptResult } from '@shared/scripts/script-executor-types';
import type { ResponseVariableScope } from '@shared/types/scripts';
import { create } from 'zustand';

/** Where a send's response variables can be kept; an absent id means nowhere to save. */
export interface RuntimeVariablesTarget {
  runtimeKey: string;
  environmentId: string | undefined;
  collectionId: string | undefined;
}

interface RuntimeVariablesState {
  byScope: Record<string, Record<string, string>>;
  clear: (scopeKey: string) => void;
  /**
   * Keep what a send's response variables set. A row that keeps its value in the
   * environment or collection replaces an older session value of that name.
   */
  absorb: (target: RuntimeVariablesTarget, test: ScriptResult | undefined) => void;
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
  absorb: (target, test) => {
    const kept: Record<ResponseVariableScope, boolean> = {
      runtime: true,
      request: false,
      environment: target.environmentId !== undefined,
      collection: target.collectionId !== undefined,
    };
    const moved = (test?.responseVariables ?? []).filter((o) => o.set && kept[o.scope]);
    if (moved.length === 0) return;
    set((state) => {
      const values = { ...state.byScope[target.runtimeKey] };
      for (const { name } of moved) delete values[name];
      Object.assign(values, test?.runtimeWrites);
      return { byScope: { ...state.byScope, [target.runtimeKey]: values } };
    });
  },
}));
