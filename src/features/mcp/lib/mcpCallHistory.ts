/**
 * History entries for interactive MCP calls (#904). Each tool call, prompt
 * get and resource read made from an MCP tab writes one entry: the tab's
 * request with that call as its operation (`defaultMethod` / `defaultParams`,
 * see `mcpOperation.ts`), so re-opening the entry opens the tab on that call,
 * plus the JSON-RPC reply as the response. Control calls (ping, subscribe,
 * log level) and cancelled calls are not recorded.
 *
 * The params are the masked copy the builder logs (`{{secret}}` values
 * hidden); `addHistoryItem` then redacts the request's credentials and caps
 * the response body like every other entry.
 */

import { buildMcpRunReply } from '@shared/protocol/mcp-run';
import { v4 as uuidv4 } from 'uuid';
import { useHistoryStore } from '@/store/useHistoryStore';
import type { McpRequest, Response } from '@/types';
import { type McpConsoleCall, mirrorMcpCallToConsole } from './mcpConsoleMirror';
import { type McpOperation, serializeMcpOperation } from './mcpOperation';

/** Larger call arguments are left out of the entry (the operation is kept). */
export const HISTORY_MCP_PARAMS_LIMIT = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The operation a logged call ran, or null for a call that is not one. */
export function mcpOperationOfCall(method: string, params: unknown): McpOperation | null {
  const args = isRecord(params) ? params : undefined;
  if (method.startsWith('tools/call:')) {
    return {
      kind: 'tool',
      name: method.slice('tools/call:'.length),
      ...(args && { arguments: args }),
    };
  }
  if (method.startsWith('prompts/get:')) {
    const prompt = args
      ? Object.fromEntries(
          Object.entries(args).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])
        )
      : undefined;
    return {
      kind: 'prompt',
      name: method.slice('prompts/get:'.length),
      ...(prompt && { arguments: prompt }),
    };
  }
  if (method === 'resources/read' && args && typeof args.uri === 'string') {
    return { kind: 'resource', uri: args.uri };
  }
  return null;
}

function operationFields(operation: McpOperation) {
  const fields = serializeMcpOperation(operation);
  if (fields.defaultParams.length <= HISTORY_MCP_PARAMS_LIMIT || operation.kind === 'resource') {
    return fields;
  }
  const { arguments: _dropped, ...withoutArgs } = operation;
  return serializeMcpOperation(withoutArgs);
}

function responseOf(call: McpConsoleCall, requestId: string): Response {
  const { result } = call;
  const reply = result.ok
    ? buildMcpRunReply({ result: result.result })
    : result.jsonRpcError
      ? buildMcpRunReply({ error: result.jsonRpcError })
      : undefined;
  const body = reply?.body ?? JSON.stringify({ error: result.ok ? '' : result.error }, null, 2);
  return {
    id: uuidv4(),
    requestId,
    // As the console mirror: 200 for a JSON-RPC reply, 0 when none arrived.
    status: reply ? 200 : 0,
    statusText: reply?.statusText ?? (result.ok ? 'OK' : result.error),
    headers: {},
    body,
    size: new TextEncoder().encode(body).length,
    time: result.durationMs,
    timestamp: Date.now(),
    ...(reply && { mcpOutcome: reply.outcome }),
  };
}

/** Add one interactive MCP call to History; no-op for calls that are not an operation. */
export function addMcpCallToHistory(call: McpConsoleCall & { request: McpRequest }): void {
  if (!call.result.ok && call.result.cancelled) return;
  const operation = mcpOperationOfCall(call.method, call.params);
  if (!operation) return;
  const request: McpRequest = { ...call.request, ...operationFields(operation) };
  useHistoryStore.getState().addHistoryItem(request, responseOf(call, request.id));
}

/** Console mirror + History entry for one interactive MCP call. */
export function recordMcpCall(call: McpConsoleCall & { request: McpRequest }): void {
  mirrorMcpCallToConsole(call);
  addMcpCallToHistory(call);
}
