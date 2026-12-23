import type { ScriptResult } from '@shared/scripts/script-executor-types';

type TabScriptResult = { preRequest?: ScriptResult; test?: ScriptResult } | null | undefined;

/**
 * Listed field by field: the rest (variables, writes, edited headers and
 * metadata, visualizer data) holds values, which are often tokens.
 */
const withoutValues = (phase: ScriptResult): ScriptResult => ({
  success: phase.success,
  logs: phase.logs,
  errors: phase.errors,
  variables: {},
  ...(phase.tests ? { tests: phase.tests } : {}),
  ...(phase.responseVariables ? { responseVariables: phase.responseVariables } : {}),
});

/** What a tab saves of its last script run: tests, logs and errors, no variable values. */
export function persistableScriptResult(result: TabScriptResult): TabScriptResult {
  if (!result) return result;
  return {
    ...(result.preRequest ? { preRequest: withoutValues(result.preRequest) } : {}),
    ...(result.test ? { test: withoutValues(result.test) } : {}),
  };
}
