import { type OwsTaskBinding, owsResourceId } from '@shared/ows/bindings';
import { owsCallFailure, owsCallOutput, owsRequestVariables } from '@shared/ows/call-output';
import { executeOwsWorkflow, type OwsExecutionResult } from '@shared/ows/executor';
import { getGraphqlOperation, getGraphqlResponseErrors } from '@shared/ows/graphql-operation';
import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
import {
  type LoadedCollection,
  type LoadedRequest,
  type LoadedRequestOf,
  loadCollection,
} from './collectionLoader';
import { executeHttp } from './executors/http';
import { isKeylessClientCert } from './executors/http-transport';
import type { ExecuteOptions, ExecuteOutcome, OAuth2TokenCache } from './executors/types';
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
 * The workflow's starting state: `--env` values, then the collection's enabled
 * variables (later wins) — the app's `globals < env < collection` seed.
 */
export function workflowSeedVariables(
  env: Record<string, string>,
  collection: LoadedCollection
): Record<string, string> {
  const seed: Record<string, string> = { ...env };
  for (const v of collection.meta.variables ?? []) {
    if (v.enabled !== false) seed[v.key] = v.value;
  }
  return seed;
}

/**
 * Variables for one bound call, as the app resolves them: the seed, then the
 * request's ancestor folder variables (outer → inner), then only the values
 * prior workflow steps changed from the seed — an unchanged seed value never
 * overrides the request's folder scope.
 */
export function callVariables(
  seed: Record<string, string>,
  folderVariables: Record<string, string> | undefined,
  workflowState: Record<string, unknown>
): Record<string, string> {
  const incoming = owsRequestVariables(workflowState);
  const overrides = Object.fromEntries(
    Object.entries(incoming).filter(([key, value]) => seed[key] !== value)
  );
  return { ...seed, ...(folderVariables ?? {}), ...overrides };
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

function collectCalls(
  list: unknown,
  path: string,
  calls: Array<{ path: string; method: string }>
): void {
  if (!Array.isArray(list)) return;
  for (const [index, entry] of list.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const named = Object.entries(entry as Record<string, unknown>)[0];
    if (!named) continue;
    const [name, task] = named;
    if (!task || typeof task !== 'object' || Array.isArray(task)) continue;
    const value = task as Record<string, unknown>;
    const taskPath = `${path}/${index}/${name}`;
    if (
      value.call === 'http' &&
      value.with &&
      typeof value.with === 'object' &&
      typeof (value.with as { method?: unknown }).method === 'string'
    ) {
      calls.push({ path: taskPath, method: (value.with as { method: string }).method });
    }
    if ('do' in value) collectCalls(value.do, `${taskPath}/do`, calls);
    if ('try' in value) collectCalls(value.try, `${taskPath}/try`, calls);
    if (value.catch && typeof value.catch === 'object' && 'do' in value.catch) {
      collectCalls((value.catch as { do?: unknown }).do, `${taskPath}/catch/do`, calls);
    }
  }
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
  const calls: Array<{ path: string; method: string }> = [];
  collectCalls(selected.artifact.workflow.do, '/do', calls);
  for (const call of calls) {
    const binding = selected.artifact.bindings.tasks[call.path];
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
    const binding = selected.artifact.bindings.tasks[call.path];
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
  // The app runs a bound request's scripts; this command does not, so say so
  // rather than let a chained `pm.environment.set` go missing without a word.
  const scripted = new Map<string, string>();
  for (const call of calls) {
    const resourceId = selected.artifact.bindings.tasks[call.path]?.resourceId;
    const request = collection.requests.find((item) => toOwsResourceId(item) === resourceId);
    if (resourceId === undefined || request?.type !== 'http') continue;
    const { preRequestScript, testScript } = request.request;
    if (preRequestScript?.trim() || testScript?.trim() || hasResponseVariables(request.request)) {
      scripted.set(resourceId, request.request.name);
    }
  }
  if (scripted.size > 0) {
    const names = [...scripted.values()].map((name) => `"${name}"`).join(', ');
    warn(
      `[restura] WARNING: scripts and response variables are not run by workflow runs. Skipped on ${names}. ` +
        'To pass a value to a later step, read it from the response, for example ${.login.body.token}.\n'
    );
  }
  // client_credentials tokens are reused within this workflow run only.
  const oauth2TokenCache: OAuth2TokenCache = new Map();
  // Same layering as the app's workflow runner (`useOwsWorkflowExecution`) and
  // `restura run`: the workflow state is seeded with `--env` < collection
  // variables (so `if:` conditions and `set` tasks see collection values too).
  const initialVariables = workflowSeedVariables(options.variables, collection);
  return executeOwsWorkflow({
    workflow: selected.artifact.workflow,
    bindings: selected.artifact.bindings,
    variables: initialVariables,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    dispatcher: {
      async dispatch(call): Promise<unknown> {
        const item = resolveBoundHttpRequest(
          collection,
          call.binding.resourceId,
          call.method,
          call.binding
        );
        const outcome = await dependencies.executeHttp(item, {
          vars: callVariables(initialVariables, item.folderVariables, call.variables),
          timeoutMs: call.timeoutMs ?? options.timeoutMs,
          allowLocalhost: options.allowLocalhost,
          ...(options.allowPrivateIps ? { allowPrivateIps: true } : {}),
          signal: call.signal,
          oauth2TokenCache,
          ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
          ...(options.fetcher ? { fetcher: options.fetcher } : {}),
          ...(options.oauthFetch ? { oauthFetch: options.oauthFetch } : {}),
        });
        const failure = owsCallFailure({
          resourceId: call.binding.resourceId,
          status: outcome.status,
          transportError: outcome.errorMessage,
        });
        if (failure !== undefined || !outcome.passed) {
          throw new Error(failure ?? `Saved request ${call.binding.resourceId} failed.`);
        }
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
