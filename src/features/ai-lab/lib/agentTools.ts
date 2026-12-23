import type { AgentTool, AgentToolSourceAdapter, ToolSource } from '@shared/agent-lab';
import { postmanBlockedReasonFor } from '@shared/collections/postman/auth-guard';
import { redactBody, redactHeaders } from '@shared/protocol/ai/redaction';
import { redactToolUrl } from '@shared/protocol/ai/url-redaction';
import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
import {
  findInheritedAuthWithSource,
  resolveEffectiveAuth,
} from '@/features/auth/lib/authInheritance';
import { executeRequest } from '@/features/http/lib/requestExecutor';
import {
  buildSavedRequestVariableResolution,
  collectionScopedResolver,
} from '@/lib/shared/activeRequestScopes';
import { buildValueMap } from '@/lib/shared/variableScopes';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { Collection, CollectionItem, HttpRequest, Response } from '@/types';

type ExecuteHttp = (request: HttpRequest, signal?: AbortSignal) => Promise<Response>;

export { redactToolUrl };

/**
 * Tool results go to the agent's model (often a cloud provider), so apply the
 * same default-mode redaction the assistant applies to response context:
 * credential headers (Set-Cookie, Authorization, ...) are masked and
 * token-looking body fragments are replaced. Without this, session cookies
 * leak to the provider and a body with `access_token` trips the proxy's
 * `detectUnredactedSecrets` guard, failing the whole run.
 */
function redactToolResponseHeaders(
  headers: Response['headers']
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] = Array.isArray(value)
      ? value.map((entry) => redactHeaders({ [name]: entry }, 'default')[name] ?? '')
      : (redactHeaders({ [name]: value }, 'default')[name] ?? '');
  }
  return out;
}

export function createResturaRequestTool(
  request: HttpRequest,
  execute: ExecuteHttp,
  hasExecutableScripts = false
): AgentTool {
  const readOnly =
    request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS';
  return {
    definition: {
      name: `restura_request_${request.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64),
      description: `${request.method} ${request.name}: ${redactToolUrl(request.url)}`,
      inputSchema: { type: 'object', additionalProperties: false },
    },
    // A GET is not read-only when a request or inherited script can send
    // follow-up traffic or mutate variables. The runner asks for approval
    // before executing every scripted request.
    permissionClass: readOnly && !hasExecutableScripts ? 'read' : 'mutation',
    async execute(_arguments, { signal }) {
      signal.throwIfAborted();
      const response = await execute(request, signal);
      signal.throwIfAborted();
      return [
        {
          type: 'json',
          value: {
            status: response.status,
            statusText: response.statusText,
            headers: redactToolResponseHeaders(response.headers),
            body: redactBody(response.body, 'default'),
            timeMs: response.time,
            sizeBytes: response.size,
          },
        },
      ];
    },
  };
}

function itemHasScripts(items: CollectionItem[], requestId: string, inherited = false): boolean {
  for (const item of items) {
    const scripted = inherited || Boolean(item.preRequestScript?.trim() || item.testScript?.trim());
    if ((item.id === requestId || item.request?.id === requestId) && item.request) {
      return (
        scripted ||
        (item.request.type === 'http' && hasResponseVariables(item.request)) ||
        ('preRequestScript' in item.request &&
          Boolean(item.request.preRequestScript?.trim() || item.request.testScript?.trim()))
      );
    }
    if (item.items && itemHasScripts(item.items, requestId, scripted)) return true;
  }
  return false;
}

function findItem(items: CollectionItem[], id: string): CollectionItem | undefined {
  for (const item of items) {
    if (item.id === id || item.request?.id === id) return item;
    const nested = item.items ? findItem(item.items, id) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

export async function resolveResturaAgentTools(sources: ToolSource[]): Promise<AgentTool[]> {
  const tools: AgentTool[] = [];
  const requestIdByToolName = new Map<string, string>();
  for (const source of sources) {
    if (source.kind !== 'restura-request') {
      throw new Error(`${source.kind} tool sources need their runtime adapter configured`);
    }
    const collections = useCollectionStore.getState().collections;
    let owningCollection: Collection | undefined;
    let item: CollectionItem | undefined;
    for (const collection of collections) {
      const candidate = findItem(collection.items ?? [], source.requestId);
      if (candidate) {
        owningCollection = collection;
        item = candidate;
        break;
      }
    }
    if (item?.request?.type !== 'http') {
      throw new Error(`HTTP request tool not found: ${source.requestId}`);
    }
    const collection = owningCollection;
    const itemId = item.id;
    const hasExecutableScripts = Boolean(
      collection?.preRequestScript?.trim() ||
        collection?.testScript?.trim() ||
        itemHasScripts(collection?.items ?? [], item.request.id)
    );
    const tool = createResturaRequestTool(
      item.request,
      async (request, signal) => {
        signal?.throwIfAborted();
        const collectionVars = buildValueMap({ collection: collection?.variables });
        // The same scope an interactive send of this saved request gets: its
        // collection and folders, and only environments that apply to that
        // collection (another collection's environment never answers a token).
        const {
          values: envVars,
          environmentValues,
          secretVariables,
          sendSecretNames,
          collectionId,
        } = buildSavedRequestVariableResolution(itemId);
        // Postman send guard (#1232): refuse rather than substitute an
        // ancestor credential for an explicit `noauth` / unsupported auth.
        const blocked = collection
          ? postmanBlockedReasonFor(collection, request.id, 'Restura', request.auth)
          : undefined;
        if (blocked) throw new Error(`agent request tool ${request.id} ${blocked}`);
        const inherited = collection
          ? findInheritedAuthWithSource(collection, request.id)
          : undefined;
        const effectiveAuth = resolveEffectiveAuth(request.auth, inherited?.auth);
        const requestForExec =
          effectiveAuth === request.auth ? request : { ...request, auth: effectiveAuth };
        const result = await executeRequest({
          request: requestForExec,
          envVars,
          // `pm.environment`'s view, as an interactive send gives scripts.
          environmentVars: environmentValues,
          secretVariables,
          secretNames: sendSecretNames,
          globalSettings: useSettingsStore.getState().settings,
          // The owning collection's scope, not the active tab's.
          resolveVariables: collectionScopedResolver(collectionId),
          collectionVars,
          ...(signal ? { signal } : {}),
        });
        signal?.throwIfAborted();
        if (
          hasExecutableScripts &&
          collection &&
          result.transportOk &&
          result.collectionVarsMutations
        ) {
          useCollectionStore
            .getState()
            .applyCollectionVarMutations(collection.id, result.collectionVarsMutations);
        }
        return result.response;
      },
      hasExecutableScripts
    );
    // Names are sanitized and cut to 64 chars; two requests can collapse to one.
    const firstRequestId = requestIdByToolName.get(tool.definition.name);
    if (firstRequestId !== undefined) {
      throw new Error(
        `agent tool name collision: requests ${firstRequestId} and ${item.request.id} both map to "${tool.definition.name}"`
      );
    }
    requestIdByToolName.set(tool.definition.name, item.request.id);
    tools.push(tool);
  }
  return tools;
}

export function createResturaRequestToolSourceAdapter(): AgentToolSourceAdapter {
  return {
    kind: 'restura-request',
    async resolve(source) {
      if (source.kind !== 'restura-request') {
        throw new Error(`Restura request adapter cannot resolve ${source.kind} tools`);
      }
      return resolveResturaAgentTools([source]);
    },
  };
}
