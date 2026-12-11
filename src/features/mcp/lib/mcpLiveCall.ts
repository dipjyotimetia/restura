/**
 * The MCP tab's live call (#899), kept apart from `mcpRunRequest` so the
 * builder can name it without loading the run-time (script engine) chunk.
 *
 * Passed as `protocolOptions[MCP_LIVE_CALL_OPTION]`, it makes the call over the
 * tab's own live session instead of a pooled one, so the pre-request / test
 * scripts run exactly as in a collection run while the session stays the
 * user's. The tab resolves the call's arguments itself when invoked.
 */
export const MCP_LIVE_CALL_OPTION = 'mcpLiveCall';

/** What a live call reports: the shape of `runJsonRpc`'s result. */
export type McpLiveCall = () => Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
  jsonRpcError?: { code: number; message: string; data?: unknown };
}>;
