import { consoleScriptOutput } from '@/features/registry/consoleScriptOutput';
import type { ProtocolScriptResult } from '@/features/registry/types';
import { createProtocolConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import type { GrpcRequest, GrpcResponse } from '@/types';

/**
 * Mirror one interactive gRPC call (unary or a whole stream) into the unified
 * console, failures included. Callers mirror the final attempt only: one entry
 * per user action.
 */
export function mirrorGrpcCallToConsole(
  request: GrpcRequest,
  response: GrpcResponse,
  scriptResult?: ProtocolScriptResult
): void {
  const { logs, tests } = consoleScriptOutput(scriptResult);
  const sentMetadata: Record<string, string> = {};
  for (const m of request.metadata) {
    if (m.enabled && m.key) sentMetadata[m.key] = m.value;
  }
  useConsoleStore.getState().addEntry(
    createProtocolConsoleEntry({
      protocol: 'grpc',
      method: `${request.service}/${request.method}`,
      url: request.url,
      headers: sentMetadata,
      ...(request.message ? { body: request.message } : {}),
      response,
      ...(logs.length > 0 && { scriptLogs: logs }),
      ...(tests.length > 0 && { tests }),
      nativeDraft: {
        kind: 'grpc',
        credentialsOmitted: true,
        url: request.url,
        service: request.service,
        method: request.method,
        message: request.message,
        metadata: sentMetadata,
        methodType: request.methodType,
      },
    })
  );
}
