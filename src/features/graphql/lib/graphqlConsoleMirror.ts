import type { RequestEvidence } from '@/features/http/lib/requestEvidence';
import { consoleScriptOutput } from '@/features/registry/consoleScriptOutput';
import type { ProtocolScriptResult } from '@/features/registry/types';
import { sanitizeConsoleUrl } from '@/lib/shared/console-sanitization';
import { mirrorStreamMessage } from '@/store/streamMirror';
import {
  type ConsoleEntryExtra,
  type ConsoleTest,
  createProtocolConsoleEntry,
  useConsoleStore,
} from '@/store/useConsoleStore';
import type { Response as ApiResponse, HttpRequest } from '@/types';
import type { SubscriptionMessage } from './subscriptionClient';

export interface GraphQLConsoleCall {
  /** The wire-shaped request (URL and headers may still hold `{{variables}}`). */
  request: HttpRequest;
  /** The `{ query, variables, operationName }` envelope as typed. */
  body: string;
  query: string;
  /** The variables as JSON text. */
  variables: string;
  operationName?: string | null | undefined;
  response: ApiResponse;
  /** The typed URL, when `request.url` lacks its query rows. */
  typedUrl?: string | undefined;
  /** The URL and headers as sent, secret values masked. Absent when nothing was sent. */
  sent?: RequestEvidence | undefined;
  scripts?: ProtocolScriptResult | undefined;
  /** Replaces the scripts' own tests: a run adds its contract checks. */
  tests?: ConsoleTest[] | undefined;
  /** Tags of the collection run this call belongs to. */
  run?: Pick<ConsoleEntryExtra, 'runId' | 'runLabel' | 'iteration'> | undefined;
}

/** Mirror one GraphQL send into the unified console, failures included. */
export function mirrorGraphQLCallToConsole(call: GraphQLConsoleCall): void {
  const { request, response, scripts, sent } = call;
  const url = call.typedUrl ?? request.url;
  const headers: Record<string, string> = {};
  for (const h of request.headers) if (h.enabled && h.key) headers[h.key] = h.value;
  const output = consoleScriptOutput(scripts);
  const { logs } = output;
  const tests = call.tests ?? output.tests;
  useConsoleStore.getState().addEntry(
    createProtocolConsoleEntry({
      protocol: 'graphql',
      method: request.method,
      url,
      headers: sent?.headers ?? headers,
      // A GET carries the operation in the URL and has no body.
      ...(request.method === 'GET' ? {} : { body: call.body }),
      response,
      ...(logs.length > 0 && { scriptLogs: logs }),
      ...(tests.length > 0 && { tests }),
      extra: { ...call.run, ...(sent && { resolvedUrl: sent.url }) },
      nativeDraft: {
        kind: 'graphql',
        credentialsOmitted: true,
        url,
        headers,
        query: call.query,
        variables: call.variables,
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
        payload: `Connected to ${sanitizeConsoleUrl(url)}${message.protocol ? ` (${message.protocol})` : ''}`,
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
