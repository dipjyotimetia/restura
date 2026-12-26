import type { ResponseRetentionMode } from '@shared/collection-run/evidence';
import {
  buildGraphQLWireRequest,
  type GraphQLEnvelope,
  graphqlEnvelopeFromBody,
} from '@shared/graphql/wire';
import { isAbortError } from '@shared/protocol/abort-error';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { mirrorGraphQLCallToConsole } from '@/features/graphql/lib/graphqlConsoleMirror';
import { mirrorGrpcCallToConsole } from '@/features/grpc/lib/grpcConsoleMirror';
import { httpConsoleEntry } from '@/features/http/lib/httpConsoleEntry';
import { scriptOutcomeOf } from '@/features/http/lib/requestScriptPhases';
import { buildDisplayUrl } from '@/features/http/lib/urlQuery';
import { mirrorMcpRunToConsole } from '@/features/mcp/lib/mcpConsoleMirror';
import { consoleScriptOutput } from '@/features/registry/consoleScriptOutput';
import { keyValuePairsToRecord } from '@/lib/shared/utils';
import { useCollectionRunStore } from '@/store/useCollectionRunStore';
import {
  type ConsoleTest,
  createProtocolConsoleEntry,
  useConsoleStore,
} from '@/store/useConsoleStore';
import {
  type Response as ApiResponse,
  type Collection,
  type GrpcResponse,
  GrpcStatusCode,
  type HttpRequest,
} from '@/types';
import {
  type CollectionRequestResult,
  type CollectionRunResult,
  type RequestCompleteInfo,
  type RunProgress,
  runCollection,
} from '../lib/collectionRunner';
import type { IterationRow } from '../lib/dataLoader';
import type { RunnableRequest } from '../lib/flattenRunnables';
import { resolveRunVariables } from '../lib/runVariables';

export interface StartRunArgs {
  collection: Collection;
  scopeName: string;
  runnables: RunnableRequest[];
  /** Environment id ('none' or unknown ⇒ no environment vars). */
  environmentId: string;
  iterations: number;
  dataRows: IterationRow[];
  delayMs: number;
  stopOnFailure: boolean;
  retention: ResponseRetentionMode;
}

// Run-variable resolution lives in lib/ (pure store reads); re-exported here
// for existing callers.
export { buildBaseVars, type RunVariables } from '../lib/runVariables';

/** What the console needs of a finished request; workflow runs mirror their calls with it too. */
export type RunConsoleInfo = Pick<
  RequestCompleteInfo,
  'request' | 'response' | 'scripts' | 'sent' | 'failure' | 'runId' | 'scopeName'
> & {
  result: Pick<
    CollectionRequestResult,
    'status' | 'error' | 'durationMs' | 'assertions' | 'iteration'
  >;
};

/** What a request that never got a response is shown with: status 0, or gRPC's UNKNOWN. */
function failedResponse({ request, result, failure }: RunConsoleInfo): ApiResponse {
  const body = result.error ?? (failure instanceof Error ? failure.message : 'Request failed');
  return {
    id: uuidv4(),
    requestId: request.id,
    // Status 0 means OK in gRPC.
    status: request.type === 'grpc' ? GrpcStatusCode.UNKNOWN : 0,
    statusText: 'Error',
    headers: {},
    body,
    size: new Blob([body]).size,
    time: result.durationMs ?? 0,
    timestamp: Date.now(),
  };
}

/** Mirror a finished run request into the Console, tagged by run. */
export function pushConsoleEntry(info: RunConsoleInfo): void {
  const { request, sent } = info;
  // Stopping a run is not a failed request.
  if (info.result.status === 'skipped') return;
  if (!info.response && isAbortError(info.failure)) return;
  const response = info.response ?? failedResponse(info);
  const scripts = info.scripts ?? scriptOutcomeOf(info.failure)?.scriptResult;
  const { logs } = consoleScriptOutput(scripts);
  const tests: ConsoleTest[] = info.result.assertions.map((a) => ({
    name: a.name,
    passed: a.passed,
    ...(a.error ? { error: a.error } : {}),
  }));
  const tags = {
    runId: info.runId,
    runLabel: info.scopeName,
    iteration: info.result.iteration,
  };
  const run = { tags, tests };

  if (request.type === 'http' && request.body.type === 'graphql') {
    const typed = typedGraphQL(request);
    mirrorGraphQLCallToConsole({
      ...typed,
      typedUrl: buildDisplayUrl(request.url, request.params),
      response,
      sent,
      scripts,
      run,
    });
    return;
  }
  if (request.type === 'http') {
    useConsoleStore
      .getState()
      .addEntry(httpConsoleEntry({ request, response, evidence: sent, logs, tests, extra: tags }));
    return;
  }

  if (request.type === 'grpc') {
    mirrorGrpcCallToConsole(request, response as GrpcResponse, scripts, run);
    return;
  }
  if (request.type === 'mcp') {
    mirrorMcpRunToConsole(request, response, logs, run);
    return;
  }
  // SSE: no draft, its panel is not a request tab the console can open.
  useConsoleStore.getState().addEntry(
    createProtocolConsoleEntry({
      protocol: 'sse',
      method: 'SSE',
      url: request.url,
      headers: keyValuePairsToRecord(request.headers),
      response,
      ...(logs.length > 0 && { scriptLogs: logs }),
      ...(tests.length > 0 && { tests }),
      extra: tags,
    })
  );
}

/** A saved GraphQL request as the GraphQL module shapes it, `{{variables}}` as typed. */
function typedGraphQL(request: HttpRequest) {
  const text = request.body.graphqlVariables ?? '';
  let envelope: GraphQLEnvelope;
  let variables: string;
  let body: string;
  try {
    envelope = graphqlEnvelopeFromBody(request.body);
    variables = JSON.stringify(envelope.variables ?? {});
    body = JSON.stringify(envelope);
  } catch {
    // `{"limit": {{limit}}}` is JSON only once its variables are filled in.
    envelope = graphqlEnvelopeFromBody({ ...request.body, graphqlVariables: '' });
    variables = text;
    const rest = JSON.stringify({ ...envelope, variables: undefined });
    body = `${rest.slice(0, -1)},"variables":${text}}`;
  }
  const wire = buildGraphQLWireRequest(request, envelope);
  return {
    request: wire.ok ? wire.request : request,
    body,
    query: envelope.query,
    variables,
    operationName: envelope.operationName,
  };
}

/**
 * Drives a collection / folder run: assembles base variables, runs the loop,
 * throttles progress to the UI, mirrors each request into the Console, and on
 * completion persists the result to `useCollectionRunStore` (so it survives the
 * dialog closing and shows up in the Runs panel).
 */
export function useCollectionRun() {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastEmit = useRef(0);
  const pendingEmit = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(false);
  const runGenerationRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runGenerationRef.current += 1;
      const controller = abortRef.current;
      abortRef.current = null;
      clearTimeout(pendingEmit.current);
      controller?.abort();
    };
  }, []);

  const start = useCallback((args: StartRunArgs) => {
    if (!mountedRef.current || abortRef.current) return;
    setProgress(null);
    setRunning(true);
    lastEmit.current = -Infinity;
    const ac = new AbortController();
    abortRef.current = ac;
    const runGeneration = ++runGenerationRef.current;
    const isCurrent = () => mountedRef.current && runGeneration === runGenerationRef.current;

    const { selectedEnvironment, globalVars, baseVars, environmentVars, secretNames } =
      resolveRunVariables(args.environmentId, args.collection);

    void runCollection(
      {
        collection: args.collection,
        scopeName: args.scopeName,
        runnables: args.runnables,
        baseVars,
        globalVars,
        environmentVars,
        secretNames,
        iterations: args.iterations,
        dataRows: args.dataRows,
        delayMs: args.delayMs,
        stopOnFailure: args.stopOnFailure,
        retention: args.retention,
        ...(args.environmentId !== 'none' ? { environmentId: args.environmentId } : {}),
        ...(selectedEnvironment ? { environmentName: selectedEnvironment.name } : {}),
      },
      (p) => {
        if (!isCurrent()) return;
        // At most one update per 100 ms, but a held-back one is shown once that is
        // over: the next may be a long request away ("Starting…" stayed on screen).
        clearTimeout(pendingEmit.current);
        const show = () => {
          if (!isCurrent()) return;
          lastEmit.current = performance.now();
          setProgress({ ...p, results: [...p.results] });
        };
        const wait = lastEmit.current + 100 - performance.now();
        if (p.done || wait <= 0) show();
        else pendingEmit.current = setTimeout(show, wait);
      },
      ac.signal,
      (info) => {
        if (isCurrent()) pushConsoleEntry(info);
      }
    )
      .then((result: CollectionRunResult) => {
        // Persist any run that produced results even after the dialog closed
        // ("Stop and close" unmounts before the aborted run settles); the
        // isCurrent guard only protects UI state and toasts.
        if (isCurrent() || result.requests.length > 0) {
          useCollectionRunStore.getState().addRun(result);
        }
      })
      .catch((error: unknown) => {
        if (isCurrent()) {
          toast.error('Collection run failed', {
            description: error instanceof Error ? error.message : String(error),
          });
        }
      })
      .finally(() => {
        if (abortRef.current === ac) abortRef.current = null;
        if (isCurrent()) setRunning(false);
      });
  }, []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  return { running, progress, start, stop };
}
