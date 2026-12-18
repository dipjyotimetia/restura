import type { ArazzoDispatcher, ArazzoExecutionResult } from '@shared/arazzo/executor';
import { executeArazzoWorkflow } from '@shared/arazzo/executor';
import type { HttpMethod, HttpRequest } from '@shared/types';
import { useCallback, useRef, useState } from 'react';
import { protocolRegistry } from '@/features/registry/registry';
import type { ArazzoStoredDocument } from '@/store/useArazzoWorkflowStore';
import type { Response as ApiResponse } from '@/types';

/**
 * Kafka, MQTT and SSE message steps run only in the Restura CLI in this
 * release (capability `workflows.arazzoMessageSteps`); the app fails them
 * explicitly instead of skipping them.
 */
export const ARAZZO_MESSAGE_STEPS_CLI_ONLY =
  'Arazzo message steps (Kafka, MQTT, SSE) run in the Restura CLI in this release: restura workflow run <file>.';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

type RunHttp = (request: HttpRequest, signal: AbortSignal) => Promise<ApiResponse>;

function flatHeaders(headers: ApiResponse['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    out[key] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

/**
 * The renderer's Arazzo dispatcher: HTTP steps go through the same protocol
 * adapter as a Send (Electron IPC on desktop, the Worker proxy on web and
 * self-host), so each backend's SSRF guard and header policy apply.
 */
export function createRendererArazzoDispatcher(runHttp: RunHttp): ArazzoDispatcher {
  return {
    async http(call) {
      const method = call.method.toUpperCase();
      if (!METHODS.has(method)) throw new Error(`HTTP method ${call.method} is not supported.`);
      const request: HttpRequest = {
        id: `arazzo:${call.workflowId}/${call.stepId}`,
        name: `${call.workflowId}/${call.stepId}`,
        type: 'http',
        method: method as HttpMethod,
        url: call.url,
        headers: Object.entries(call.headers).map(([key, value], index) => ({
          id: `h${index}`,
          key,
          value,
          enabled: true,
        })),
        params: [],
        body: call.body === undefined ? { type: 'none' } : { type: 'text', raw: call.body },
        auth: { type: 'none' },
      };
      const response = await runHttp(request, call.signal);
      if (response.status === 0) throw new Error(response.body || 'The request failed.');
      return {
        statusCode: response.status,
        headers: flatHeaders(response.headers),
        body: response.body,
      };
    },
    async send() {
      throw new Error(ARAZZO_MESSAGE_STEPS_CLI_ONLY);
    },
    async subscribe() {
      throw new Error(ARAZZO_MESSAGE_STEPS_CLI_ONLY);
    },
  };
}

const runViaRegistry: RunHttp = async (request, signal) => {
  const protocol = protocolRegistry.get('http');
  if (!protocol) throw new Error('HTTP protocol adapter is unavailable.');
  return protocol.runRequest(request, { signal, variables: {} });
};

export interface ArazzoRunRequest {
  stored: ArazzoStoredDocument;
  workflowId: string;
  inputs: Record<string, unknown>;
  serverOverrides?: Record<string, string>;
}

export function useArazzoWorkflowExecution(runHttp: RunHttp = runViaRegistry) {
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<ArazzoExecutionResult | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const run = useCallback(
    async ({ stored, workflowId, inputs, serverOverrides }: ArazzoRunRequest) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setIsRunning(true);
      setResult(null);
      try {
        const execution = await executeArazzoWorkflow({
          document: stored.document,
          sources: stored.sources,
          workflowId,
          inputs,
          ...(serverOverrides ? { serverOverrides } : {}),
          dispatcher: createRendererArazzoDispatcher(runHttp),
          signal: controller.signal,
        });
        if (controllerRef.current === controller) setResult(execution);
        return execution;
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setIsRunning(false);
        }
      }
    },
    [runHttp]
  );

  const stop = useCallback(() => controllerRef.current?.abort(), []);
  return { isRunning, result, run, stop };
}
