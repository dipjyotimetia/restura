import type { ProtocolScriptResult } from '@/features/registry/types';
import { mirrorStreamMessage } from '@/store/streamMirror';
import { createProtocolConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import type { Response as ApiResponse, HttpRequest } from '@/types';
import type { SubscriptionMessage } from './subscriptionClient';

export interface GraphQLConsoleCall {
  /** The wire-shaped request (URL and headers may still hold `{{variables}}`). */
  request: HttpRequest;
  /** The `{ query, variables, operationName }` envelope as typed. */
  body: string;
  query: string;
  variables: unknown;
  operationName?: string | null | undefined;
  response: ApiResponse;
  /** The URL as sent, secret values masked. Absent when nothing was sent. */
  sentUrl?: string | undefined;
  scripts?: ProtocolScriptResult | undefined;
}

/** Mirror one interactive GraphQL send into the unified console, failures included. */
export function mirrorGraphQLCallToConsole(call: GraphQLConsoleCall): void {
  const { request, response, scripts, sentUrl } = call;
  const headers: Record<string, string> = {};
  for (const h of request.headers) if (h.enabled && h.key) headers[h.key] = h.value;
  const logs = [...(scripts?.preRequest?.logs ?? []), ...(scripts?.test?.logs ?? [])];
  const tests = (scripts?.test?.tests ?? []).map((t) => ({
    name: t.name,
    passed: t.passed,
    ...(t.error ? { error: t.error } : {}),
  }));
  useConsoleStore.getState().addEntry(
    createProtocolConsoleEntry({
      protocol: 'graphql',
      method: request.method,
      url: request.url,
      headers,
      // A GET carries the operation in the URL and has no body.
      ...(request.method === 'GET' ? {} : { body: call.body }),
      response,
      ...(logs.length > 0 && { scriptLogs: logs }),
      ...(tests.length > 0 && { tests }),
      ...(sentUrl !== undefined && { extra: { resolvedUrl: sentUrl } }),
      nativeDraft: {
        kind: 'graphql',
        credentialsOmitted: true,
        url: request.url,
        headers,
        query: call.query,
        variables: JSON.stringify(call.variables),
        ...(call.operationName ? { operationName: call.operationName } : {}),
      },
    })
  );
}

/**
 * Mirror a subscription's lifecycle and events into the Frames and Timeline tabs.
 * Pass the URL as typed: a resolved one could carry a secret variable's value.
 */
export function mirrorSubscriptionMessage(
  connectionId: string,
  operationName: string | null | undefined,
  url: string,
  message: Omit<SubscriptionMessage, 'id' | 'type'> & {
    type: SubscriptionMessage['type'] | 'cancelled';
  }
): void {
  const base = {
    protocol: 'graphql' as const,
    connectionId,
    label: operationName || 'subscription',
    timestamp: message.timestamp,
  };
  switch (message.type) {
    case 'data':
      mirrorStreamMessage({
        ...base,
        direction: 'in',
        payload: JSON.stringify(message.payload, null, 2) ?? '',
      });
      return;
    case 'error':
      mirrorStreamMessage({
        ...base,
        direction: 'system',
        payload: message.error ?? 'Subscription error',
        error: true,
      });
      return;
    case 'connected':
      mirrorStreamMessage({
        ...base,
        direction: 'system',
        payload: `Connected to ${url}${message.protocol ? ` (${message.protocol})` : ''}`,
      });
      return;
    case 'complete':
      mirrorStreamMessage({ ...base, direction: 'system', payload: 'Subscription completed' });
      return;
    case 'cancelled':
      mirrorStreamMessage({ ...base, direction: 'system', payload: 'Subscription cancelled' });
      return;
    case 'connecting':
      return; // `connected` or `error` follows and says more
  }
}
