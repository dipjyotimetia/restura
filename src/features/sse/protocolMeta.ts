/**
 * The light half of the SSE protocol module: metadata, defaults, variable
 * injection and the tab connection binding. The registry entry
 * (`registry/bootstrap`) pairs it with a lazy load of `./protocol` (the
 * workflow stream runtime), and `sseManager` is reached through
 * `withConnectionManager`, so neither lands in the entry chunk.
 */
import { v4 as uuidv4 } from 'uuid';
import type { ProtocolMeta } from '@/features/registry/lazyProtocol';
import { injectString } from '@/features/workflows/lib/variableHelpers';
import {
  tabStoreConnectionLifecycle,
  withConnectionManager,
} from '@/lib/shared/connection-lifecycle';
import type { Request, SseRequest } from '@/types';
import { useSseStore } from './store/useSseStore';

export function createDefaultSseRequest(): SseRequest {
  return {
    id: uuidv4(),
    name: 'New SSE Request',
    type: 'sse',
    url: '',
    headers: [],
    params: [],
    auth: { type: 'none' },
    reconnectOnResume: true,
  };
}

// Resolve {{var}} references in the SSE request shape before a workflow run —
// parity with injectHttpVariables/injectGraphQLVariables. Without this hook the
// DAG executor (sseSubscribe node) would stream the raw request with literal
// placeholders in url/headers/params. Auth credential values are resolved at the
// wire (the interactive client) but not here, matching HTTP's injectVariables
// (which also leaves auth untouched).
export function injectSseVariables(
  request: Request,
  variables: Record<string, string>,
  secretNames?: readonly string[]
): Request {
  if (request.type !== 'sse') return request;
  const sse = request as SseRequest;
  const inject = (text: string) => injectString(text, variables, secretNames);
  return {
    ...sse,
    url: inject(sse.url),
    headers: sse.headers.map((h) => ({ ...h, key: inject(h.key), value: inject(h.value) })),
    params: sse.params.map((p) => ({ ...p, key: inject(p.key), value: inject(p.value) })),
  };
}

// Each SSE tab owns its stream (it keeps running in background tabs);
// closing the tab stops it like closing a WebSocket tab disconnects.
export const sseConnectionLifecycle = tabStoreConnectionLifecycle(useSseStore, (connectionId) =>
  withConnectionManager(
    'sse',
    async () => (await import('./lib/sseManager')).sseManager,
    (manager) => manager.disconnect(connectionId)
  )
);

export const sseProtocolMeta: ProtocolMeta = {
  id: 'sse',
  label: 'SSE',
  tabType: 'sse',
  defaultRequest: createDefaultSseRequest,
  injectVariables: injectSseVariables,
  connectionLifecycle: sseConnectionLifecycle,
};
