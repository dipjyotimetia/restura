import type { OwsExecutionResult, OwsExecutionStep } from '@shared/ows/executor';
import { executeOwsWorkflow } from '@shared/ows/executor';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { type OwsStoredWorkflow, workflowTitle } from '@/store/useWorkflowStore';
import { createOwsCallDispatcher } from '../lib/owsCallDispatcher';
import { findWorkflowGraphqlMutations } from '../lib/workflowGraphql';
import { createWorkflowVariables } from '../lib/workflowVariables';

/** Runs one stored OWS workflow at a time, with live step results, Stop and unmount cancellation. */
export function useOwsWorkflowExecution() {
  const collections = useCollectionStore((state) => state.collections);
  const globalVariables = useGlobalsStore((state) => state.vars);
  const controllerRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<OwsExecutionResult | null>(null);
  const [steps, setSteps] = useState<OwsExecutionStep[]>([]);
  const [runningPath, setRunningPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Closing the executor must have the same cancellation semantics as Stop.
  // Without this cleanup a dialog unmount could leave a policy-enforced call
  // running invisibly in the background.
  useEffect(
    () => () => {
      runGenerationRef.current += 1;
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    []
  );

  const run = useCallback(
    async (
      workflow: OwsStoredWorkflow,
      options: { allowGraphqlMutations?: boolean } = {}
    ): Promise<OwsExecutionResult> => {
      if (controllerRef.current) {
        throw new Error('A workflow is already running. Stop it before starting another run.');
      }
      const collection = collections.find((candidate) => candidate.id === workflow.collectionId);
      if (!collection) throw new Error('The workflow collection is unavailable.');
      let mutations: ReturnType<typeof findWorkflowGraphqlMutations>;
      try {
        mutations = findWorkflowGraphqlMutations(
          workflow.document,
          workflow.bindings,
          collection.items
        );
      } catch (cause) {
        const message =
          cause instanceof Error ? cause.message : 'Workflow GraphQL validation failed.';
        setError(message);
        throw new Error(message);
      }
      if (mutations.length > 0 && !options.allowGraphqlMutations) {
        throw new Error(
          `Workflow contains GraphQL mutation steps (${mutations.map((mutation) => mutation.name).join(', ')}). Confirm before running.`
        );
      }
      // The scope rule of a single send: the active environment over its base,
      // global ones included, and never another collection's.
      const [baseEnvironment, subEnvironment] = useEnvironmentStore
        .getState()
        .getActiveEnvironmentChain()
        .filter(
          (environment) =>
            environment.collectionId === undefined || environment.collectionId === collection.id
        );
      const scope = createWorkflowVariables({
        collection,
        globals: globalVariables,
        baseEnvironment,
        subEnvironment,
      });
      const controller = new AbortController();
      controllerRef.current = controller;
      const runGeneration = ++runGenerationRef.current;
      setIsRunning(true);
      setResult(null);
      setSteps([]);
      setRunningPath(null);
      setError(null);

      try {
        const execution = await executeOwsWorkflow({
          workflow: workflow.document,
          bindings: workflow.bindings,
          variables: scope.initial,
          signal: controller.signal,
          dispatcher: createOwsCallDispatcher({
            workflowName: workflowTitle(workflow),
            collection,
            baseEnvironment,
            subEnvironment,
            scope,
          }),
          onStepStart: ({ taskPath }) => {
            if (runGeneration === runGenerationRef.current) setRunningPath(taskPath);
          },
          onStep: (step) => {
            if (runGeneration === runGenerationRef.current) setSteps((done) => [...done, step]);
          },
        });
        if (runGeneration === runGenerationRef.current) setResult(execution);
        return execution;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : 'Workflow execution failed.';
        if (runGeneration === runGenerationRef.current) setError(message);
        throw cause;
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          if (runGeneration === runGenerationRef.current) {
            setIsRunning(false);
            setRunningPath(null);
          }
        }
      }
    },
    [collections, globalVariables]
  );

  const stop = useCallback(() => controllerRef.current?.abort(), []);
  const getMutationSteps = useCallback(
    (workflow: OwsStoredWorkflow) => {
      const collection = collections.find((candidate) => candidate.id === workflow.collectionId);
      if (!collection) return [];
      try {
        return findWorkflowGraphqlMutations(workflow.document, workflow.bindings, collection.items);
      } catch {
        // The execution preflight reports malformed GraphQL as a visible workflow error.
        return [];
      }
    },
    [collections]
  );
  return { isRunning, result, steps, runningPath, error, run, stop, getMutationSteps };
}
