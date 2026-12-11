/**
 * The light half of the MCP protocol module: metadata, defaults and variable
 * injection. The registry entry (`registry/bootstrap`) pairs it with a lazy
 * load of `./protocol`, so the client (JSON-RPC session, transports, scripts)
 * loads on the first MCP run, not in the entry chunk.
 */
import { v4 as uuidv4 } from 'uuid';
import type { ProtocolMeta } from '@/features/registry/lazyProtocol';
import { injectString } from '@/features/workflows/lib/variableHelpers';
import type { McpRequest, Request } from '@/types';

export function createDefaultMcpRequest(): McpRequest {
  return {
    id: uuidv4(),
    name: 'New MCP Request',
    type: 'mcp',
    url: '',
    transport: 'streamable-http',
    headers: [],
    auth: { type: 'none' },
  };
}

/** Substitute `{{var}}` in every stringy MCP field. Pure. */
export function injectMcpVariables(
  request: Request,
  variables: Record<string, string>,
  secretNames?: readonly string[]
): Request {
  if (request.type !== 'mcp') return request;
  const mcp = request as McpRequest;
  const inject = (text: string) => injectString(text, variables, secretNames);
  return {
    ...mcp,
    url: inject(mcp.url),
    headers: mcp.headers.map((h) => ({ ...h, key: inject(h.key), value: inject(h.value) })),
    ...(mcp.defaultMethod !== undefined ? { defaultMethod: inject(mcp.defaultMethod) } : {}),
    ...(mcp.defaultParams !== undefined ? { defaultParams: inject(mcp.defaultParams) } : {}),
  };
}

export const mcpProtocolMeta: ProtocolMeta = {
  id: 'mcp',
  label: 'MCP',
  tabType: 'mcp',
  defaultRequest: createDefaultMcpRequest,
  injectVariables: injectMcpVariables,
};
