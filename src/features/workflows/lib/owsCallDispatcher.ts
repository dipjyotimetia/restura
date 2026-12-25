import { postmanBlockedReasonFor } from '@shared/collections/postman/auth-guard';
import type { OwsTaskBinding } from '@shared/ows/bindings';
import { owsCallFailure, owsCallOutput, owsScriptFailure } from '@shared/ows/call-output';
import { ExecutionTimeoutError } from '@shared/ows/execution-scope';
import type { OwsBoundCallRequest, OwsCallDispatcher } from '@shared/ows/executor';
import { getGraphqlResponseErrors } from '@shared/ows/graphql-operation';
import { v4 as uuidv4 } from 'uuid';
import { findInheritedAuth } from '@/features/auth/lib/authInheritance';
import { pushConsoleEntry } from '@/features/collections/hooks/useCollectionRun';
import { createRunAuthSession } from '@/features/collections/lib/collectionRunnerAuth';
import type { RequestEvidence } from '@/features/http/lib/requestEvidence';
import { protocolRegistry } from '@/features/registry/registry';
import type { ProtocolModule } from '@/features/registry/types';
import { findAncestorFolderVariables } from '@/lib/shared/activeRequestScopes';
import { secretVariableNames } from '@/lib/shared/variableScopes';
import type { Response as ApiResponse, Collection, Environment, HttpRequest } from '@/types';
import { findItemByReference } from './collectionHelpers';
import type { createWorkflowVariables } from './workflowVariables';

export interface OwsCallDispatcherInput {
  /** Shown as the run's name in the Console. */
  workflowName: string;
  collection: Collection;
  baseEnvironment: Environment | undefined;
  subEnvironment: Environment | undefined;
  scope: ReturnType<typeof createWorkflowVariables>;
}

interface ResolvedCall {
  itemId: string;
  request: HttpRequest;
  graphql: boolean;
  protocol: ProtocolModule;
}

/** The saved request a call is bound to, or why it cannot be sent. */
function resolveCall(
  collection: Collection,
  { binding, method }: { binding: OwsTaskBinding; method: string }
): ResolvedCall {
  const { resourceId } = binding;
  const item = findItemByReference(collection.items, resourceId);
  const request = item?.request;
  if (!item || request?.type !== 'http') {
    throw new Error(`Workflow binding ${resourceId} does not resolve to a saved HTTP request.`);
  }
  const graphql = 'protocol' in binding && binding.protocol === 'graphql';
  if (request.method !== method) {
    throw new Error(
      `Workflow call method ${method} does not match saved request method ${request.method}.`
    );
  }
  if (graphql && (request.method !== 'POST' || request.body.type !== 'graphql')) {
    throw new Error(
      `Workflow GraphQL binding ${resourceId} does not resolve to a saved GraphQL POST request.`
    );
  }
  if (!graphql && request.body.type === 'graphql') {
    throw new Error(
      `Workflow HTTP binding ${resourceId} cannot resolve to a saved GraphQL request.`
    );
  }
  const protocol = protocolRegistry.get(graphql ? 'graphql' : 'http');
  if (!protocol) {
    throw new Error(`${graphql ? 'GraphQL' : 'HTTP'} protocol adapter is unavailable.`);
  }
  // Send guard (#1232): never substitute an ancestor credential for an unsupported auth.
  const blocked = postmanBlockedReasonFor(collection, request.id, 'Restura');
  if (blocked) throw new Error(blocked);
  return { itemId: item.id, request, graphql, protocol };
}

/**
 * Renderer adapter for the trusted, binding-only OWS dispatcher. It resolves
 * saved HTTP resources locally, preserves normal auth/SSRF protocol policy,
 * and never forwards OWS endpoint/header/body data to the request runner.
 */
export function createOwsCallDispatcher(input: OwsCallDispatcherInput): OwsCallDispatcher {
  const { collection, baseEnvironment, subEnvironment, scope } = input;
  // A token refreshed by one step is reused by later steps and persisted
  // onto the saved request when it owns that OAuth2 auth.
  const runAuth = createRunAuthSession(collection.id);
  const runId = uuidv4();

  const dispatch = async (bound: OwsBoundCallRequest): Promise<unknown> => {
    const { binding, signal, variables, assign } = bound;
    const { itemId, request, graphql, protocol } = resolveCall(collection, bound);
    // Nearest folder auth, else the collection auth (single-send rule).
    const inheritedAuth = findInheritedAuth(collection, request.id);
    const authed = runAuth.authed(request, inheritedAuth);
    // Folder scope is keyed by the collection ITEM id, not the logical path.
    const folderVariables = findAncestorFolderVariables(collection.items, itemId);
    const call = scope.beginCall(variables, folderVariables);
    const startedAt = Date.now();
    let transportError: string | undefined;
    let sent: RequestEvidence | undefined;
    let response: ApiResponse | undefined;
    let failure: unknown;
    try {
      // `runRequest` substitutes after the pre-request script ran, as a
      // single send and a Collection run do.
      response = await protocol.runRequest(authed, {
        signal,
        bulk: true,
        variables: call.variables,
        secretNames: secretVariableNames(
          baseEnvironment?.variables,
          subEnvironment?.variables,
          collection.variables,
          ...(folderVariables ?? [])
        ),
        onAuthRefreshed: runAuth.onRefreshed(request, inheritedAuth),
        onScriptResult: call.onScriptResult,
        onRequestSent: (evidence) => {
          sent = evidence;
        },
        onTransportError: (message) => {
          transportError = message;
        },
        protocolOptions: call.protocolOptions,
      });
    } catch (cause) {
      failure = cause;
    }
    // The scripts' writes are kept when the step fails too, as in a Collection run.
    const { changed, fold } = call.settle();
    assign(changed);
    const scripts = call.scripts();
    const callFailure =
      response && !call.skipped()
        ? owsCallFailure({
            resourceId: binding.resourceId,
            status: response.status,
            statusText: response.statusText,
            transportError,
          })
        : undefined;
    const reason = callFailure ?? owsScriptFailure(binding.resourceId, fold);
    // Stopping a run is not a failed request; running out of time is.
    const stopped = signal.aborted && !(signal.reason instanceof ExecutionTimeoutError);
    if (!call.skipped() && !(stopped && !response)) {
      pushConsoleEntry({
        request: authed,
        ...(response ? { response } : {}),
        ...(scripts ? { scripts } : {}),
        ...(sent ? { sent } : {}),
        ...(failure === undefined ? {} : { failure }),
        runId,
        scopeName: input.workflowName,
        result: {
          status: failure === undefined && reason === undefined ? 'success' : 'failed',
          iteration: 0,
          durationMs: response?.time ?? Date.now() - startedAt,
          assertions: fold.assertions,
          ...(failure instanceof Error ? { error: failure.message } : {}),
        },
      });
    }
    if (!response) throw failure;
    if (reason !== undefined) throw new Error(reason);
    if (call.skipped()) return bound.skip();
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
  };

  return { dispatch, check: (call) => void resolveCall(collection, call) };
}
