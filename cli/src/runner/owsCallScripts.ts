import { CLI_SCOPE_POLICY, RunScope } from '@shared/collection-run/scope';
import { foldScriptPhases, type ScriptFold } from '@shared/collection-run/verdict';
import { applyVarMutations } from '@shared/collections/variable-mutations';
import { owsRequestVariables } from '@shared/ows/call-output';
import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
import type { LoadedCollection, LoadedRequestOf } from './collectionLoader.js';
import type { ExecuteOutcome } from './executors/types.js';
import {
  applyPreRequestMetadata,
  type RunScriptResult,
  runPreRequestScript,
  runTestScript,
} from './scriptRunner.js';

type HttpItem = LoadedRequestOf<'http'>;

export interface OwsCallRun {
  /** Absent when the pre-request script called `pm.execution.skipRequest()`. */
  outcome?: ExecuteOutcome;
  /** What the scripts and their tests came to. */
  fold: ScriptFold;
  /** The variables the scripts changed, for the workflow's state (`undefined` = removed). */
  changed: Record<string, string | undefined>;
}

/**
 * The variables and scripts of one workflow run, as the app's workflow runner has
 * them: the scopes and `pm.*` views of a Collection run, with what the workflow's
 * own steps changed on top. Script writes last for the run and are not saved.
 */
export function createOwsCallScripts(env: Record<string, string>, collection: LoadedCollection) {
  const collectionVars: Record<string, string> = {};
  for (const v of collection.meta.variables ?? []) {
    if (v.enabled !== false) collectionVars[v.key] = v.value;
  }
  const environmentVars = { ...env };
  const scope = new RunScope({
    policy: CLI_SCOPE_POLICY,
    environment: env,
    collection: collectionVars,
  }).beginIteration({});
  const runCtx = {
    collectionVars,
    environmentVars,
    iterationData: {},
    iteration: 0,
    iterationCount: 1,
  };

  const absorb = (before: Record<string, string>, result: RunScriptResult) => {
    applyVarMutations(environmentVars, result.environmentMutations);
    scope.absorb([
      {
        before,
        after: result.scriptVariables,
        responseVariables: result.responseVariables,
        collectionMutations: result.collectionMutations,
      },
    ]);
  };

  return {
    /** What the workflow's own `${…}` paths start with: `--env`, then the collection's variables. */
    initial: scope.requestVars(),

    /** Send one bound request with its scripts around it. */
    async run(
      item: HttpItem,
      workflowState: Record<string, unknown>,
      send: (item: HttpItem, vars: Record<string, string>) => Promise<ExecuteOutcome>
    ): Promise<OwsCallRun> {
      const before = scope.requestVars();
      // Only what workflow steps changed may override the request's folder scope.
      const overrides = Object.fromEntries(
        Object.entries(owsRequestVariables(workflowState)).filter(
          ([key, value]) => before[key] !== value
        )
      );
      let vars = { ...scope.requestVars(item.folderVariables), ...overrides };
      let sendItem = item;
      let pre: RunScriptResult | undefined;
      let test: RunScriptResult | undefined;
      let outcome: ExecuteOutcome | undefined;
      const { preRequestScript, testScript } = item.request;

      if (preRequestScript?.trim()) {
        pre = await runPreRequestScript(preRequestScript, item, vars, runCtx);
        absorb(vars, pre);
        sendItem = applyPreRequestMetadata(item, pre, vars) as HttpItem;
        vars = pre.variables;
      }
      if (!pre?.execution?.skipRequested) {
        outcome = await send(sendItem, vars);
        if (testScript?.trim() || hasResponseVariables(item.request)) {
          test = await runTestScript(testScript ?? '', sendItem, outcome, vars, runCtx);
          absorb(vars, test);
        }
      }

      const after = scope.requestVars();
      const changed: Record<string, string | undefined> = {};
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (before[key] !== after[key]) changed[key] = after[key];
      }
      return {
        ...(outcome ? { outcome } : {}),
        fold: foldScriptPhases(
          [
            { label: 'pre-request', outcome: pre },
            { label: 'test', outcome: test },
          ],
          { labelErrors: false }
        ),
        changed,
      };
    },
  };
}
