/** What one request's scripts did in a collection run: their verdict and their variable writes. */
import type { IterationScope } from '@shared/collection-run/scope';
import { foldScriptPhases, type PhaseOutcome } from '@shared/collection-run/verdict';
import { applyVarMutations } from '@shared/collections/variable-mutations';
import {
  mergeEnvironmentMutations,
  saveScriptEnvironmentWrites,
} from '@/features/environments/lib/scriptEnvironmentMutations';
import type { ProtocolScriptResult } from '@/features/registry/types';
import { useCollectionStore } from '@/store/useCollectionStore';

/** A script phase in the shape the shared fold reads (`tests` become assertions). */
function phaseOutcome(phase: ProtocolScriptResult['preRequest']): PhaseOutcome | undefined {
  if (!phase) return undefined;
  return {
    assertions: (phase.tests ?? []).map((t) => ({
      name: t.name,
      passed: t.passed,
      ...(t.error ? { error: t.error } : {}),
      ...(t.skipped ? { skipped: true } : {}),
    })),
    errors: phase.errors,
    execution: phase.execution,
  };
}

export interface SettleScriptPhasesInput {
  scripts: ProtocolScriptResult | undefined;
  /** The request's variables before its pre-request script ran. */
  startVars: Record<string, string>;
  iteration: Pick<IterationScope, 'absorb'>;
  collectionId: string;
  environmentId: string | undefined;
  /** `pm.environment`'s live view for the run, updated in place. */
  runEnvironment: Record<string, string> | undefined;
}

/**
 * Carry the writes of both phases into the run and persist them, then fold the
 * phases into one verdict. Collection writes persist once per request (test wins
 * on conflict): persisting rewrites the whole encrypted collections tree.
 */
export function settleScriptPhases(input: SettleScriptPhasesInput) {
  const { scripts, startVars, collectionId, environmentId, runEnvironment } = input;
  const collectionMutations = input.iteration.absorb(
    [scripts?.preRequest, scripts?.test].flatMap((phase) =>
      phase
        ? [
            {
              before: startVars,
              after: phase.variables ?? {},
              collectionMutations: phase.collectionMutations,
              globalsMutations: phase.globalsMutations,
            },
          ]
        : []
    )
  );
  if (Object.keys(collectionMutations).length > 0) {
    useCollectionStore.getState().applyCollectionVarMutations(collectionId, collectionMutations);
  }
  // `pm.environment.set/unset` persist to the run's environment as they happen
  // (Postman semantics); within the run they already carry forward through the
  // scope above. No environment: nothing persists.
  const mutations = mergeEnvironmentMutations(scripts?.preRequest, scripts?.test);
  saveScriptEnvironmentWrites({ environmentId, collectionId, mutations });
  if (runEnvironment) applyVarMutations(runEnvironment, mutations);

  return foldScriptPhases(
    [
      { label: 'pre-request', outcome: phaseOutcome(scripts?.preRequest) },
      { label: 'test', outcome: phaseOutcome(scripts?.test) },
    ],
    { labelErrors: false }
  );
}
