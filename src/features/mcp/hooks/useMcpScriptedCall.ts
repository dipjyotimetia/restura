import { useCallback } from 'react';
import type { McpCall } from '@/features/mcp/lib/mcpClient';
import { MCP_LIVE_CALL_OPTION, type McpLiveCall } from '@/features/mcp/lib/mcpLiveCall';
import {
  type McpOperation,
  parseMcpOperation,
  serializeMcpOperation,
} from '@/features/mcp/lib/mcpOperation';
import { useRequestRunner } from '@/features/registry/useRequestRunner';
import type { McpRequest } from '@/types';

/** True when the request has a pre-request or test script to run. */
export function mcpHasScripts(request: Pick<McpRequest, 'preRequestScript' | 'testScript'>) {
  return Boolean(request.preRequestScript?.trim() || request.testScript?.trim());
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * Run one interactive MCP call (#899) through the same path as a collection
 * run (`runMcpRequest` via `useRequestRunner`), over the tab's live session,
 * so its pre-request / test scripts run and their results land on the tab.
 * Without scripts the call is made directly, exactly as before.
 *
 * `invoke` makes the call with arguments the tab already resolved when the
 * user invoked it; the result is returned whatever the scripts did, so the
 * call log and console show it as usual.
 */
export function useMcpScriptedCall(request: McpRequest | null) {
  const { run } = useRequestRunner();
  return useCallback(
    async (target: McpOperation, invoke: () => Promise<McpCall>): Promise<McpCall> => {
      if (!request || !mcpHasScripts(request)) return invoke();
      // Saved arguments of the same tool / prompt are what the scripts see.
      const current = parseMcpOperation(request);
      const operation =
        target.kind !== 'resource' && current?.kind === target.kind && current.name === target.name
          ? current
          : target;
      let pending: Promise<McpCall> | undefined;
      const live: McpLiveCall = async () => {
        pending = invoke();
        const call = await pending;
        if (call.ok) return { ok: true, result: call.result };
        return {
          ok: false,
          error: call.error,
          ...(call.jsonRpcError ? { jsonRpcError: call.jsonRpcError } : {}),
        };
      };
      const started = Date.now();
      try {
        await run({ ...request, ...serializeMcpOperation(operation) }, 'mcp', {
          protocolOptions: { [MCP_LIVE_CALL_OPTION]: live },
        });
      } catch (error) {
        // The call failed (or a newer send replaced this run): log it as it ended.
        if (pending) return pending;
        // Never sent: a refused variable, or the run was cancelled first.
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - started,
          ...(isAbort(error) ? { cancelled: true as const } : {}),
        };
      }
      return pending ?? { ok: false, error: 'The call was not sent', durationMs: 0 };
    },
    [request, run]
  );
}
