import type { ScriptResult } from '@shared/scripts/script-executor-types';

type TabScriptResult = { preRequest?: ScriptResult; test?: ScriptResult } | null | undefined;

/** A phase without the values it read or wrote: those are often tokens. */
function withoutValues(phase: ScriptResult): ScriptResult {
  const {
    runtimeWrites: _runtime,
    environmentMutations: _environment,
    collectionMutations: _collection,
    globalsMutations: _globals,
    ...rest
  } = phase;
  return { ...rest, variables: {} };
}

/** What a tab saves of its last script run: tests, logs and errors, no variable values. */
export function persistableScriptResult(result: TabScriptResult): TabScriptResult {
  if (!result) return result;
  return {
    ...(result.preRequest ? { preRequest: withoutValues(result.preRequest) } : {}),
    ...(result.test ? { test: withoutValues(result.test) } : {}),
  };
}
