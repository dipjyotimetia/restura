import { collectOwsCalls, type OwsTaskBinding, owsResourceId } from '@shared/ows/bindings';
import { owsCallFailure, owsCallOutput, owsScriptFailure } from '@shared/ows/call-output';
import { executeOwsWorkflow, type OwsExecutionResult } from '@shared/ows/executor';
import { getGraphqlOperation, getGraphqlResponseErrors } from '@shared/ows/graphql-operation';
import {
  type LoadedCollection,
  type LoadedRequest,
  type LoadedRequestOf,
  loadCollection,
} from './collectionLoader';
import { executeHttp } from './executors/http';
import { isKeylessClientCert } from './executors/http-transport';
import type { ExecuteOptions, ExecuteOutcome, OAuth2TokenCache } from './executors/types';
import { createOwsCallScripts } from './owsCallScripts';
import { discoverOwsWorkspace } from './owsWorkspaceLoader';

export type OwsWorkspaceRunOptions = Omit<ExecuteOptions, 'vars'> & {
  /** Values available to OWS set tasks and saved HTTP request variables. */
  variables: Record<string, string>;
  /** Explicit non-interactive approval for saved GraphQL mutation calls. */
  allowMutations?: boolean;
};

export interface OwsWorkspaceRunnerDependencies {
  loadCollection(path: string): Promise<LoadedCollection>;
  executeHttp(item: LoadedRequest, options: ExecuteOptions): Promise<ExecuteOutcome>;
  /** Run-level warnings (stderr by default). */
  warn?(message: string): void;
}

const defaultDependencies: OwsWorkspaceRunnerDependencies = { loadCollection, executeHttp };

type GraphqlBinding = Extract<OwsTaskBinding, { protocol: 'graphql' }>;

function isGraphqlBinding(binding: OwsTaskBinding | undefined): binding is GraphqlBinding {
  return binding !== undefined && 'protocol' in binding && binding.protocol === 'graphql';
}

/**
 * The portable binding reference of a loaded request, as the app writes it.
 * Folder names come from `folderPath`, not from splitting `relativePath`: a name
 * may hold a `/` itself, which the app escapes.
 */
export function toOwsResourceId(
  request: Pick<LoadedCollection['requests'][number], 'relativePath' | 'folderPath'>
): string {
  const folders = request.folderPath;
  const prefix = folders.length > 0 ? `${folders.join('/')}/` : '';
  const name = request.relativePath.startsWith(prefix)
    ? request.relativePath.slice(prefix.length)
    : request.relativePath;
  return owsResourceId([...folders, name]);
}

function resolveBoundHttpRequest(
  collection: LoadedCollection,
  resourceId: string,
  method: string,
  binding?: OwsTaskBinding
): LoadedRequestOf<'http'> {
  // `relativePath` is the canonical logical OpenCollection request path. It
  // is portable across machines and intentionally goes stale on a rename,
  // rather than silently binding an OWS call to a different saved request.
  const matches = collection.requests.filter(
    (candidate) => toOwsResourceId(candidate) === resourceId
  );
  const [item, ...duplicates] = matches;
  if (!item) {
    throw new Error(`OWS binding ${resourceId} does not resolve to a saved request.`);
  }
  if (duplicates.length > 0) {
    throw new Error(`OWS binding ${resourceId} resolves to multiple saved requests.`);
  }
  if (item.type !== 'http') {
    throw new Error(`OWS binding ${resourceId} is not an HTTP request.`);
  }
  const request = item.request;
  if (request.method !== method) {
    throw new Error(
      `OWS binding ${resourceId} method does not match its saved HTTP request (${method}).`
    );
  }
  if (isGraphqlBinding(binding)) {
    if (request.method !== 'POST' || request.body.type !== 'graphql') {
      throw new Error(
        `OWS GraphQL binding ${resourceId} does not resolve to a saved GraphQL POST request.`
      );
    }
  } else if (request.body.type === 'graphql') {
    throw new Error(`OWS HTTP binding ${resourceId} cannot resolve to a saved GraphQL request.`);
  }
  return item;
}

/**
 * Execute the narrow OWS profile supported by the CLI.
 *
 * Only binding-only HTTP calls are allowed. Each binding resolves by its
 * canonical OpenCollection logical request path, then is delegated to the
 * existing CLI HTTP executor so URL validation, header policy, auth handling,
 * timeout, and cancellation remain in the established security path.
 */
export async function runOwsWorkspaceWorkflow(
  root: string,
  id: string,
  options: OwsWorkspaceRunOptions,
  dependencies: OwsWorkspaceRunnerDependencies = defaultDependencies
): Promise<OwsExecutionResult> {
  const workspace = await discoverOwsWorkspace(root);
  const selected = workspace.workflows.find((workflow) => workflow.id === id);
  if (!selected) throw new Error(`OWS workflow was not found in workspace: ${id}`);

  // Loading the full directory validates the OpenCollection request set before
  // any binding is resolved. `discoverOwsWorkspace` has already checked the
  // root marker and every workflow companion artifact.
  const collection = await dependencies.loadCollection(workspace.root);
  const calls = collectOwsCalls(selected.artifact.workflow);
  for (const call of calls) {
    const binding = selected.artifact.bindings.tasks[call.taskPath];
    if (!isGraphqlBinding(binding)) continue;
    const item = resolveBoundHttpRequest(collection, binding.resourceId, call.method, binding);
    const operation = getGraphqlOperation(item.request);
    if (operation.kind === 'mutation' && !options.allowMutations) {
      throw new Error(
        `Workflow contains GraphQL mutation '${operation.name ?? binding.resourceId}'; pass --allow-mutations to run it.`
      );
    }
  }
  const warn = dependencies.warn ?? ((message: string) => void process.stderr.write(message));
  // Up-front warning, like `restura run`'s: a bound request whose saved client
  // certificate has no private key is sent without mTLS. Workflow runs take no
  // run-level certificate, so the advice differs. One entry per request, not per
  // call; bindings that fail to resolve are skipped here (dispatch reports them).
  const keyless = new Map<string, string>();
  for (const call of calls) {
    const binding = selected.artifact.bindings.tasks[call.taskPath];
    if (!binding) continue;
    try {
      const item = resolveBoundHttpRequest(collection, binding.resourceId, call.method, binding);
      if (isKeylessClientCert(item.request.settings)) {
        keyless.set(binding.resourceId, item.request.name);
      }
    } catch {
      // reported when the call is dispatched
    }
  }
  const [firstKeyless] = keyless.values();
  if (firstKeyless !== undefined) {
    const more = keyless.size > 1 ? ` (and ${keyless.size - 1} more)` : '';
    const warning =
      `[restura] WARNING: the saved client certificate on request "${firstKeyless}"${more} has no ` +
      'private key (only the desktop app stores one), so it is sent without mTLS. ' +
      'Workflow runs cannot supply a certificate; save the request with its key in the desktop app.\n';
    warn(warning);
  }
  // client_credentials tokens are reused within this workflow run only.
  const oauth2TokenCache: OAuth2TokenCache = new Map();
  const scripts = createOwsCallScripts(options.variables, collection);
  const resolve = (call: { binding: OwsTaskBinding; method: string }) =>
    resolveBoundHttpRequest(collection, call.binding.resourceId, call.method, call.binding);
  return executeOwsWorkflow({
    workflow: selected.artifact.workflow,
    bindings: selected.artifact.bindings,
    variables: scripts.initial,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    dispatcher: {
      check: (call) => void resolve(call),
      async dispatch(call): Promise<unknown> {
        const { outcome, fold, changed } = await scripts.run(
          resolve(call),
          call.variables,
          (item, vars) =>
            dependencies.executeHttp(item, {
              vars,
              timeoutMs: call.timeoutMs ?? options.timeoutMs,
              allowLocalhost: options.allowLocalhost,
              ...(options.allowPrivateIps ? { allowPrivateIps: true } : {}),
              signal: call.signal,
              oauth2TokenCache,
              ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
              ...(options.fetcher ? { fetcher: options.fetcher } : {}),
              ...(options.oauthFetch ? { oauthFetch: options.oauthFetch } : {}),
            })
        );
        call.assign(changed);
        const failure =
          outcome &&
          owsCallFailure({
            resourceId: call.binding.resourceId,
            status: outcome.status,
            transportError: outcome.errorMessage,
          });
        const reason = failure ?? owsScriptFailure(call.binding.resourceId, fold);
        if (reason !== undefined) throw new Error(reason);
        if (!outcome) return call.skip();
        if (!outcome.passed) throw new Error(`Saved request ${call.binding.resourceId} failed.`);
        if (isGraphqlBinding(call.binding)) {
          const errors = getGraphqlResponseErrors(outcome.responseBody);
          if (errors.length > 0) {
            throw new Error(
              `Saved GraphQL request ${call.binding.resourceId} returned errors: ${errors.join('; ')}`
            );
          }
        }
        return owsCallOutput(
          {
            status: outcome.status,
            text: outcome.responseBody,
            bodyEncoding: outcome.responseBodyEncoding,
            headers: outcome.responseHeaders,
          },
          outcome
        );
      },
    },
  });
}
