import type { ArazzoDispatcher, ArazzoExecutionResult } from '@shared/arazzo/executor';
import { executeArazzoWorkflow } from '@shared/arazzo/executor';
import type { HttpRequest } from '@shared/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { pushConsoleEntry } from '@/features/collections/hooks/useCollectionRun';
import type { RequestEvidence } from '@/features/http/lib/requestEvidence';
import { protocolRegistry } from '@/features/registry/registry';
import { brokerSecretOps, desktopLoginResolver } from '@/features/workflows/lib/arazzoBrokerLogins';
import {
  type ArazzoDesktopTransport,
  createArazzoDesktopTransport,
} from '@/features/workflows/lib/arazzoDesktopTransport';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { getElectronAPI } from '@/lib/shared/platform';
import type { ArazzoStoredDocument } from '@/store/useArazzoWorkflowStore';
import type { Response as ApiResponse } from '@/types';

/**
 * Kafka, MQTT and SSE message steps run on desktop and in the CLI (capability
 * `workflows.arazzoMessageSteps`); web and self-host fail them explicitly
 * instead of skipping them.
 */
export const ARAZZO_MESSAGE_STEPS_UNAVAILABLE =
  'Arazzo message steps (Kafka, MQTT, SSE) run in the desktop app or the Restura CLI: restura workflow run <file>.';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** Which run a request belongs to, for the Console. */
interface RunTag {
  runId: string;
  scopeName: string;
}

type RunHttp = (request: HttpRequest, signal: AbortSignal, run: RunTag) => Promise<ApiResponse>;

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
export function createRendererArazzoDispatcher(
  runHttp: (request: HttpRequest, signal: AbortSignal) => Promise<ApiResponse>,
  messages?: ArazzoDesktopTransport
): ArazzoDispatcher {
  return {
    async http(call) {
      const method = call.method.toUpperCase();
      if (!METHODS.has(method)) throw new Error(`HTTP method ${call.method} is not supported.`);
      const request: HttpRequest = {
        id: `arazzo:${call.workflowId}/${call.stepId}`,
        name: `${call.workflowId}/${call.stepId}`,
        type: 'http',
        method: method,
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
    async send(target, message) {
      if (!messages) throw new Error(ARAZZO_MESSAGE_STEPS_UNAVAILABLE);
      return messages.send(target, message);
    },
    async subscribe(target) {
      if (!messages) throw new Error(ARAZZO_MESSAGE_STEPS_UNAVAILABLE);
      return messages.subscribe(target);
    },
  };
}

/** The desktop message transport, or undefined where message steps are unsupported. */
function desktopMessageTransport(stored: ArazzoStoredDocument): ArazzoDesktopTransport | undefined {
  if (!hasCapability('workflows.arazzoMessageSteps')) return undefined;
  const api = getElectronAPI();
  return api
    ? createArazzoDesktopTransport(api, undefined, {
        resolve: desktopLoginResolver(stored),
        secrets: brokerSecretOps,
      })
    : undefined;
}

const runViaRegistry: RunHttp = async (request, signal, run) => {
  const protocol = protocolRegistry.get('http');
  if (!protocol) throw new Error('HTTP protocol adapter is unavailable.');
  let sent: RequestEvidence | undefined;
  const response = await protocol.runRequest(request, {
    signal,
    bulk: true,
    variables: {},
    onRequestSent: (evidence) => {
      sent = evidence;
    },
  });
  pushConsoleEntry({
    ...run,
    request,
    response,
    ...(sent ? { sent } : {}),
    result: { status: 'success', assertions: [], iteration: 0 },
  });
  return response;
};

export interface ArazzoRunRequest {
  stored: ArazzoStoredDocument;
  workflowId: string;
  inputs: Record<string, unknown>;
  serverOverrides?: Record<string, string>;
}

export function useArazzoWorkflowExecution(
  runHttp: RunHttp = runViaRegistry,
  messageTransport: (
    stored: ArazzoStoredDocument
  ) => ArazzoDesktopTransport | undefined = desktopMessageTransport
) {
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<ArazzoExecutionResult | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  // A run never outlives the dialog that shows it: nothing could stop it then.
  useEffect(
    () => () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    []
  );

  const run = useCallback(
    async ({ stored, workflowId, inputs, serverOverrides }: ArazzoRunRequest) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setIsRunning(true);
      setResult(null);
      const messages = messageTransport(stored);
      const tag = { runId: uuidv4(), scopeName: workflowId };
      try {
        const execution = await executeArazzoWorkflow({
          document: stored.document,
          sources: stored.sources,
          workflowId,
          inputs,
          ...(serverOverrides ? { serverOverrides } : {}),
          dispatcher: createRendererArazzoDispatcher(
            (request, signal) => runHttp(request, signal, tag),
            messages
          ),
          signal: controller.signal,
        });
        if (controllerRef.current === controller) setResult(execution);
        return execution;
      } finally {
        await messages?.dispose();
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setIsRunning(false);
        }
      }
    },
    [runHttp, messageTransport]
  );

  const stop = useCallback(() => controllerRef.current?.abort(), []);
  return { isRunning, result, run, stop };
}
