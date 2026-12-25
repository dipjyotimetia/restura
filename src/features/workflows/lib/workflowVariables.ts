import { APP_SCOPE_POLICY, RunScope } from '@shared/collection-run/scope';
import type { ScriptFold } from '@shared/collection-run/verdict';
import { owsRequestVariables } from '@shared/ows/call-output';
import { settleScriptPhases } from '@/features/collections/lib/runScriptPhases';
import { scriptEnvironmentTargetId } from '@/features/environments/lib/scriptEnvironmentMutations';
import type { ProtocolScriptResult } from '@/features/registry/types';
import { buildValueMap, environmentScriptValues } from '@/lib/shared/variableScopes';
import type { Collection, Environment, KeyValue } from '@/types';

interface WorkflowVariablesInput {
  collection: Collection;
  globals: Record<string, string>;
  baseEnvironment: Environment | undefined;
  subEnvironment: Environment | undefined;
}

/**
 * The variables of one workflow run. Scopes, `pm.*` views and what a script's
 * write does are the Collection run's, so `pm.environment.set('token', …)` in
 * one step reaches `{{token}}` in the next. Workflow state (`set` tasks, loop
 * items) sits on top of them.
 */
export function createWorkflowVariables(input: WorkflowVariablesInput) {
  const { collection, globals, baseEnvironment, subEnvironment } = input;
  const collectionVars = buildValueMap({ collection: collection.variables });
  const runEnvironment = environmentScriptValues(
    baseEnvironment?.variables,
    subEnvironment?.variables
  );
  const environmentId = scriptEnvironmentTargetId(collection.id);
  const scope = new RunScope({
    policy: APP_SCOPE_POLICY,
    globals: { ...globals },
    environment: buildValueMap({
      baseEnvironment: baseEnvironment?.variables,
      subEnvironment: subEnvironment?.variables,
    }),
    collection: collectionVars,
  }).beginIteration({});

  return {
    /** What the workflow's own `${…}` paths start with. */
    initial: scope.requestVars(),

    beginCall(
      workflowState: Record<string, unknown>,
      folderVariables: readonly KeyValue[][] | undefined
    ) {
      const before = scope.requestVars();
      // Only what workflow steps changed may override the request's folder scope.
      const overrides = Object.fromEntries(
        Object.entries(owsRequestVariables(workflowState)).filter(
          ([key, value]) => before[key] !== value
        )
      );
      const variables: Record<string, string> = {
        ...scope.requestVars(buildValueMap({ folders: folderVariables })),
        ...overrides,
      };
      const startVars = { ...variables };
      let scripts: ProtocolScriptResult | undefined;
      return {
        variables,
        onScriptResult: (result: ProtocolScriptResult) => {
          scripts = result;
        },
        scripts: () => scripts,
        /** The pre-request script called `pm.execution.skipRequest()`: nothing was sent. */
        skipped: () => scripts?.preRequest?.execution?.skipRequested === true,
        protocolOptions: {
          honorSkipRequest: true,
          collectionId: collection.id, // its script permissions gate rs.vault and the jar
          collectionVars: { ...collectionVars },
          environmentVars: { ...runEnvironment },
        },
        /**
         * Save the scripts' writes. Returns those the workflow state must take
         * over, and what the scripts and their tests came to.
         */
        settle(): { changed: Record<string, string | undefined>; fold: ScriptFold } {
          const fold = settleScriptPhases({
            scripts,
            startVars,
            iteration: scope,
            collectionId: collection.id,
            environmentId,
            runEnvironment,
          });
          const after = scope.requestVars();
          const changed: Record<string, string | undefined> = {};
          for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (before[key] !== after[key]) changed[key] = after[key];
          }
          return { changed, fold };
        },
      };
    },
  };
}
