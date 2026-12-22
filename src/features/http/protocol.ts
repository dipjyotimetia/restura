import { v4 as uuidv4 } from 'uuid';
import type { ProtocolModule } from '@/features/registry/types';
import { readPmRunContextOptions } from '@/features/scripts/lib/pmRunContextOptions';
import { injectString } from '@/features/workflows/lib/variableHelpers';
import { escapeRegExp } from '@/lib/shared/escapeRegExp';
import { withoutSecretNames } from '@/lib/shared/resolveRequestScope';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { Response as ApiResponse, HttpRequest, Request } from '@/types';
import { executeRequest } from './lib/requestExecutor';
import { reportTransportError } from './lib/transportOutcome';
import { useActiveStreamStore } from './store/useActiveStreamStore';

function createDefaultHttpRequest(): HttpRequest {
  return {
    id: uuidv4(),
    name: 'New Request',
    type: 'http',
    method: 'GET',
    url: '',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  };
}

/**
 * Default {{var}} resolver used when no caller-supplied resolver is provided.
 *
 * The legacy `executeRequest` API takes both an explicit `envVars` map *and*
 * a `resolveVariables(text, vars?)` callback. The two are intentionally
 * redundant: callers like `useHttpRequestPage` plug in a global resolver that
 * understands collection variables, environment variables, and dynamic
 * `$randomUuid`-style helpers. The registry contract only knows about a
 * flat variables map (`ctx.variables`), so we substitute a minimal resolver
 * here that walks the same map. Task 4.4+ will route registry calls through
 * the existing hooks, at which point this fallback gets exercised mainly by
 * synthetic / programmatic callers (e.g. tests, future scriptable runners).
 */
function defaultResolveVariables(text: string, vars: Record<string, string>): string {
  let result = text;
  for (const [key, value] of Object.entries(vars)) {
    result = result.replace(new RegExp(`{{${escapeRegExp(key)}}}`, 'g'), () => value);
  }
  return result;
}

function injectHttpVariables(
  request: Request,
  variables: Record<string, string>,
  secretNames?: readonly string[]
): Request {
  if (request.type !== 'http') return request;
  const http = request as HttpRequest;
  const inject = (text: string) => injectString(text, variables, secretNames);
  return {
    ...http,
    url: inject(http.url),
    headers: http.headers.map((h) => ({
      ...h,
      key: inject(h.key),
      value: inject(h.value),
    })),
    params: http.params.map((p) => ({
      ...p,
      key: inject(p.key),
      value: inject(p.value),
    })),
    body: {
      ...http.body,
      ...(http.body.raw !== undefined ? { raw: inject(http.body.raw) } : {}),
    },
  };
}

export const httpProtocol: ProtocolModule = {
  id: 'http',
  label: 'HTTP',
  tabType: 'http',
  // A streamed send (web SSE / NDJSON) can outlive its Send click; closing the
  // tab stops it like closing a WebSocket tab disconnects.
  connectionLifecycle: {
    connectionIdForTab: (tabId) =>
      useActiveStreamStore.getState().cancels[tabId] ? tabId : undefined,
    disconnect: (tabId) => useActiveStreamStore.getState().stop(tabId),
    removeConnectionForTab: () => undefined,
    isLive: (tabId) => Boolean(useActiveStreamStore.getState().cancels[tabId]),
  },
  defaultRequest: createDefaultHttpRequest,
  injectVariables: injectHttpVariables,
  runRequest: async (request, ctx): Promise<ApiResponse> => {
    if (request.type !== 'http') {
      throw new Error(`HTTP protocol cannot run ${request.type} request`);
    }
    if (ctx.signal.aborted) {
      throw new DOMException('Request aborted', 'AbortError');
    }
    const globalSettings = useSettingsStore.getState().settings;
    const variables = ctx.variables ?? {};
    const opts = readPmRunContextOptions(ctx.protocolOptions);
    const result = await executeRequest({
      request,
      // executeRequest mutates this exact map with pre-request script writes
      // before it resolves the wire request. Do not pass a detached copy while
      // the resolver closes over `variables`.
      envVars: variables,
      globalSettings,
      // SecretRef-backed variables: drive handle-token shielding / refusal and
      // reach Electron main so it materializes them at the wire (ADR-0007).
      ...(ctx.secretVariables ? { secretVariables: ctx.secretVariables } : {}),
      ...(ctx.secretNames ? { secretNames: ctx.secretNames } : {}),
      // The second pass reads no secret: it could not tell a written token from
      // one a value brought in.
      resolveVariables: (text) =>
        defaultResolveVariables(text, withoutSecretNames(variables, ctx.secretNames ?? [])),
      ...(opts.collectionVars ? { collectionVars: opts.collectionVars } : {}),
      ...(opts.environmentVars ? { environmentVars: opts.environmentVars } : {}),
      ...(opts.iterationData ? { iterationData: opts.iterationData } : {}),
      // requestName/requestId default from `request` one layer down in
      // executeRequest's own `baseInfo` — no need to repeat that here.
      ...(opts.info ? { info: opts.info } : {}),
      ...(opts.location ? { location: opts.location } : {}),
      ...(opts.honorSkipRequest ? { honorSkipRequest: true } : {}),
      ...(opts.collectionId ? { scriptCollectionId: opts.collectionId } : {}),
      // Mid-flight cancellation (runner abort, Cancel in the response panel).
      signal: ctx.signal,
    });
    // Forward script results (pre-request + test) to the runner so the
    // Console panel sees logs/tests. `executeRequest` runs both scripts
    // inline today; this is the registry-side seam that exposes them.
    if (ctx.onScriptResult && result.scriptResult) {
      ctx.onScriptResult(result.scriptResult);
    }
    reportTransportError(result, ctx);
    if (result.evidence) ctx.onRequestSent?.(result.evidence);
    // Hand a refreshed OAuth2 token to the caller (same seam as GraphQL). Only
    // callers that pass `onAuthRefreshed` keep it: useRequestRunner, the
    // collection runner and OWS workflows (`createRunAuthSession`); any other
    // caller refreshes again on its next send.
    if (ctx.onAuthRefreshed && result.refreshedAuth) {
      ctx.onAuthRefreshed(result.refreshedAuth);
    }
    return result.response;
  },
};
