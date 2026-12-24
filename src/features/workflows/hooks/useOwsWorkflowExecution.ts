import { postmanBlockedReasonFor } from '@shared/collections/postman/auth-guard';
import { owsCallFailure, owsCallOutput } from '@shared/ows/call-output';
import type { OwsExecutionResult, OwsExecutionStep } from '@shared/ows/executor';
import { executeOwsWorkflow } from '@shared/ows/executor';
import { getGraphqlResponseErrors } from '@shared/ows/graphql-operation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { findInheritedAuth } from '@/features/auth/lib/authInheritance';
import { createRunAuthSession } from '@/features/collections/lib/collectionRunnerAuth';
import { protocolRegistry } from '@/features/registry/registry';
import { findAncestorFolderVariables } from '@/lib/shared/activeRequestScopes';
import { secretVariableNames } from '@/lib/shared/variableScopes';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import type { OwsStoredWorkflow } from '@/store/useWorkflowStore';
import { findItemByReference } from '../lib/collectionHelpers';
import { findWorkflowGraphqlMutations } from '../lib/workflowGraphql';
import { createWorkflowVariables } from '../lib/workflowVariables';

function isGraphqlBinding(binding: { kind: string; call: string }): binding is {
  kind: 'saved-request';
  call: 'http';
  protocol: 'graphql';
  resourceId: string;
} {
  return 'protocol' in binding && binding.protocol === 'graphql';
}

/**
 * Renderer adapter for the trusted, binding-only OWS dispatcher. It resolves
 * saved HTTP resources locally, preserves normal auth/SSRF protocol policy,
 * and never forwards OWS endpoint/header/body data to the request runner.
 */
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
      // A token refreshed by one step is reused by later steps and persisted
      // onto the saved request when it owns that OAuth2 auth.
      const runAuth = createRunAuthSession(collection.id);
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
          dispatcher: {
            dispatch: async (bound) => {
              const { binding, call: callKind, method, signal, variables, assign } = bound;
              if (
                binding.kind !== 'saved-request' ||
                binding.call !== 'http' ||
                callKind !== 'http'
              ) {
                throw new Error('Workflow calls require an approved saved HTTP request binding.');
              }
              const requestItem = findItemByReference(collection.items, binding.resourceId);
              const request = requestItem?.request;
              if (!requestItem || request?.type !== 'http') {
                throw new Error(
                  `Workflow binding ${binding.resourceId} does not resolve to a saved HTTP request.`
                );
              }
              const graphql = isGraphqlBinding(binding);
              if (request.method !== method) {
                throw new Error(
                  `Workflow call method ${method} does not match saved request method ${request.method}.`
                );
              }
              if (graphql && (request.method !== 'POST' || request.body.type !== 'graphql')) {
                throw new Error(
                  `Workflow GraphQL binding ${binding.resourceId} does not resolve to a saved GraphQL POST request.`
                );
              }
              if (!graphql && request.body.type === 'graphql') {
                throw new Error(
                  `Workflow HTTP binding ${binding.resourceId} cannot resolve to a saved GraphQL request.`
                );
              }
              const protocol = protocolRegistry.get(graphql ? 'graphql' : 'http');
              if (!protocol) {
                throw new Error(`${graphql ? 'GraphQL' : 'HTTP'} protocol adapter is unavailable.`);
              }
              // Postman send guard (#1232): never substitute an ancestor
              // credential for an explicit `noauth` / unsupported auth.
              const blocked = postmanBlockedReasonFor(collection, request.id, 'Restura');
              if (blocked) throw new Error(blocked);
              // Nearest folder auth, else the collection auth (single-send rule).
              const inheritedAuth = findInheritedAuth(collection, request.id);
              const authed = runAuth.authed(request, inheritedAuth);
              // Folder scope is keyed by the collection ITEM id, not the logical path.
              const ancestorFolderVariables = findAncestorFolderVariables(
                collection.items,
                requestItem.id
              );
              const call = scope.beginCall(variables, ancestorFolderVariables);
              let transportError: string | undefined;
              let response: Awaited<ReturnType<typeof protocol.runRequest>>;
              try {
                // `runRequest` substitutes after the pre-request script ran, as a
                // single send and a Collection run do.
                response = await protocol.runRequest(authed, {
                  signal,
                  variables: call.variables,
                  secretNames: secretVariableNames(
                    baseEnvironment?.variables,
                    subEnvironment?.variables,
                    collection.variables,
                    ...(ancestorFolderVariables ?? [])
                  ),
                  onAuthRefreshed: runAuth.onRefreshed(request, inheritedAuth),
                  onScriptResult: call.onScriptResult,
                  onTransportError: (message) => {
                    transportError = message;
                  },
                  protocolOptions: call.protocolOptions,
                });
              } finally {
                // Kept when the step fails too, as in a Collection run.
                assign(call.settle());
              }
              if (call.skipped()) return bound.skip();
              const failure = owsCallFailure({
                resourceId: binding.resourceId,
                status: response.status,
                statusText: response.statusText,
                transportError,
              });
              if (failure !== undefined) throw new Error(failure);
              if (graphql) {
                const errors = getGraphqlResponseErrors(response.body);
                if (errors.length > 0) {
                  throw new Error(
                    `Saved GraphQL request ${binding.resourceId} returned errors: ${errors.join('; ')}`
                  );
                }
              }
              return owsCallOutput(
                {
                  status: response.status,
                  text: response.body,
                  bodyEncoding: response.bodyEncoding,
                  headers: response.headers,
                },
                response
              );
            },
          },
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
