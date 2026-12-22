/**
 * Mirrors one interactive MCP call into the unified console, so every
 * invocation has the same visibility there as in the builder's own log.
 */
import { v4 as uuidv4 } from 'uuid';
import type { McpCall } from '@/features/mcp/lib/mcpClient';
import { keyValuePairsToRecord } from '@/lib/shared/utils';
import { createProtocolConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import type { McpRequest } from '@/types';

export interface McpConsoleCall {
  method: string;
  /** What to show as the request body: the masked copy when `{{secret}}`s were resolved. */
  params: unknown;
  result: McpCall;
  /** Console label; stdio has no URL, so it is labelled by command only. */
  consoleUrl: string;
  requestId: string;
  request: Pick<McpRequest, 'url' | 'transport' | 'headers'>;
}

export function mirrorMcpCallToConsole({
  method,
  params,
  result,
  consoleUrl,
  requestId,
  request,
}: McpConsoleCall): void {
  // A tool can fail inside a successful JSON-RPC reply; that is not an OK row.
  const toolError = result.ok && isToolError(result.result);
  const failed = !result.ok || toolError;
  const body = JSON.stringify(
    result.ok ? result.result : { error: result.error, jsonRpcError: result.jsonRpcError },
    null,
    2
  );
  useConsoleStore.getState().addEntry(
    createProtocolConsoleEntry({
      protocol: 'mcp',
      method,
      url: consoleUrl,
      ...(params !== undefined ? { body: JSON.stringify(params, null, 2) } : {}),
      response: {
        id: uuidv4(),
        requestId,
        status: failed ? 0 : 200,
        statusText: toolError
          ? 'Tool error'
          : result.ok
            ? 'OK'
            : result.cancelled
              ? 'Cancelled'
              : (result.error ?? 'Error'),
        headers: {},
        body: body ?? '',
        size: body ? new TextEncoder().encode(body).length : 0,
        time: result.durationMs,
        timestamp: Date.now(),
      },
      nativeDraft: {
        kind: 'mcp',
        credentialsOmitted: true,
        url: request.url,
        transport: request.transport,
        headers: keyValuePairsToRecord(request.headers),
        method,
        ...(params !== undefined && { params: JSON.stringify(params, null, 2) }),
      },
    })
  );
}

function isToolError(result: unknown): boolean {
  return (result as { isError?: unknown } | null)?.isError === true;
}

/** The announcer methods a tool-call announcement needs. */
interface McpCallAnnouncer {
  announceStatus: (status: string) => void;
  announceError: (error: string) => void;
  announceSuccess: (success: string) => void;
}

/** Screen readers hear the outcome of a tool call; the Result panel is not a live region. */
export function announceMcpToolResult(
  announcer: McpCallAnnouncer | null,
  name: string,
  result: McpCall
): void {
  if (!announcer) return;
  if (!result.ok) {
    if (result.cancelled) announcer.announceStatus(`Tool ${name} cancelled`);
    else announcer.announceError(`Tool ${name} failed: ${result.error}`);
    return;
  }
  if (isToolError(result.result)) announcer.announceError(`Tool ${name} returned an error`);
  else announcer.announceSuccess(`Tool ${name} finished in ${Math.round(result.durationMs)} ms`);
}
