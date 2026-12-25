import { dirname } from 'node:path';
import {
  type ArazzoDispatcher,
  type ArazzoExecutionResult,
  type ArazzoExecutionStep,
  executeArazzoWorkflow,
} from '@shared/arazzo/executor';
import type { ArazzoMessage, ArazzoSubscription } from '@shared/arazzo/messages';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { type ArazzoIssue, blockingIssues, validateArazzoDocument } from '@shared/arazzo/validate';
import type { EnvProxy } from '@shared/protocol/env-proxy';
import type { HttpMethod } from '@shared/types';
import type { Reporter, RequestRunResult, RunResult } from '../reporters/types';
import { type LoadedArazzo, loadArazzoFile } from './arazzoLoader';
import type { LoadedRequest, LoadedRequestOf } from './collectionLoader';
import { sendKafkaMessage, subscribeKafka } from './executors/arazzo-kafka';
import { sendMqttMessage, subscribeMqtt } from './executors/arazzo-mqtt';
import { subscribeSse } from './executors/arazzo-sse';
import type { BrokerPolicy, CliBrokerLogin, CliBrokerTls } from './executors/broker-guard';
import { executeHttp } from './executors/http';
import type { ExecuteOptions, ExecuteOutcome } from './executors/types';

/** Message transports; injectable so tests can swap in an in-process bus. */
export interface ArazzoMessageTransport {
  send(target: ArazzoMessageTarget, message: ArazzoMessage, signal: AbortSignal): Promise<void>;
  subscribe(target: ArazzoMessageTarget, signal: AbortSignal): Promise<ArazzoSubscription>;
}

export interface ArazzoRunOptions {
  workflowId?: string;
  inputs: Record<string, unknown>;
  serverOverrides?: Record<string, string>;
  sourceOverrides?: Record<string, string>;
  /** `--broker-auth` logins; passwords and tokens are read from the environment at dial time. */
  brokerLogins?: Record<string, CliBrokerLogin>;
  /** `--broker-tls` files (CA, client certificate and key), read at dial time. */
  brokerTls?: Record<string, CliBrokerTls>;
  /** `--broker-proxy`: the proxy Kafka and MQTT steps go through. */
  brokerProxy?: EnvProxy;
  timeoutMs: number;
  allowLocalhost: boolean;
  allowPrivateIps?: boolean;
  signal?: AbortSignal;
  reporter?: Reporter;
}

export interface ArazzoRunnerDependencies {
  executeHttp(item: LoadedRequest, options: ExecuteOptions): Promise<ExecuteOutcome>;
  /** Overrides the Kafka / MQTT / SSE transports (tests). */
  transport?: ArazzoMessageTransport;
}

export interface ArazzoRunOutcome {
  loaded: LoadedArazzo;
  issues: ArazzoIssue[];
  /** Absent when validation blocked the run. */
  execution?: ArazzoExecutionResult;
  run?: RunResult;
}

const defaultDependencies: ArazzoRunnerDependencies = { executeHttp };

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** A request built from an Arazzo step, sent through the CLI's HTTP executor. */
export function syntheticHttpRequest(
  name: string,
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string
): LoadedRequestOf<'http'> {
  return {
    type: 'http',
    relativePath: name,
    folderPath: [],
    request: {
      id: `arazzo:${name}`,
      name,
      type: 'http',
      method: method.toUpperCase() as HttpMethod,
      url,
      headers: Object.entries(headers).map(([key, value], index) => ({
        id: `h${index}`,
        key,
        value,
        enabled: true,
      })),
      params: [],
      body: body === undefined ? { type: 'none' } : { type: 'text', raw: body },
      auth: { type: 'none' },
    },
  };
}

/** The URL without its query, so input values sent as query parameters stay out of reports. */
function reportUrl(url: string): string {
  return url.split('?')[0] ?? url;
}

function reportedRequest(step: ArazzoExecutionStep, time: number): LoadedRequest {
  // A retried step runs again under the same id: each run needs a name of its own.
  const name = `${step.workflowId}/${step.stepId}${time > 1 ? ` (attempt ${time})` : ''}`;
  if (step.kind === 'http' && step.request) {
    return syntheticHttpRequest(name, step.request.method, reportUrl(step.request.url), {});
  }
  const target = step.message
    ? ` (${step.kind} ${step.message.protocol} ${step.message.address})`
    : '';
  return {
    type: 'sse',
    relativePath: name,
    folderPath: [],
    request: {
      id: `arazzo:${name}`,
      name: `${name}${target}`,
      type: 'sse',
      url: step.message ? `${step.message.protocol}://${step.message.address}` : '',
      headers: [],
      params: [],
      auth: { type: 'none' },
    },
  };
}

/** What a step without an HTTP request is, for its row. */
function rowKind(step: ArazzoExecutionStep): RequestRunResult['kind'] {
  if (step.kind === 'workflow') return 'workflow';
  const protocol = step.message?.protocol;
  return protocol === 'kafka' || protocol === 'mqtt' || protocol === 'sse' ? protocol : undefined;
}

/** `time`: how often this step has run so far, this run included. */
export function stepRunResult(step: ArazzoExecutionStep, time = 1): RequestRunResult {
  const passed = step.status === 'success';
  const kind = rowKind(step);
  const base = {
    request: reportedRequest(step, time),
    ...(kind ? { kind } : {}),
    status: step.response?.statusCode ?? 0,
    passed,
    durationMs: Math.max(0, step.completedAt - step.startedAt),
    bodyBytes: step.response ? Buffer.byteLength(step.response.body) : 0,
    ...(step.response ? { responseHeaders: step.response.headers } : {}),
  };
  if (passed) return base;
  // A failure the workflow recovered from fails neither the workflow nor its report.
  if (step.recovered) return { ...base, passed: true, recovered: step.error ?? 'Step failed.' };
  // A response that missed its success criteria is a failed assertion; no
  // response at all (refused, transport error, timeout) is an error.
  if (step.response) {
    return {
      ...base,
      assertions: [
        { name: 'Arazzo successCriteria', passed: false, error: step.error ?? 'failed' },
      ],
    };
  }
  return { ...base, errorMessage: step.error ?? 'Step failed.' };
}

function brokerPolicy(options: ArazzoRunOptions): BrokerPolicy {
  return {
    allowLocalhost: options.allowLocalhost,
    ...(options.allowPrivateIps ? { allowPrivateIps: true } : {}),
    ...(options.brokerLogins ? { logins: options.brokerLogins } : {}),
    ...(options.brokerTls ? { tls: options.brokerTls } : {}),
    ...(options.brokerProxy ? { proxy: options.brokerProxy } : {}),
  };
}

function defaultTransport(options: ArazzoRunOptions): ArazzoMessageTransport {
  const policy = brokerPolicy(options);
  return {
    async send(target, message, signal) {
      if (target.protocol === 'kafka') return sendKafkaMessage(target, message, policy);
      if (target.protocol === 'mqtt') return sendMqttMessage(target, message, policy, signal);
      throw new Error(`Sending on ${target.protocol} is not supported.`);
    },
    async subscribe(target, signal) {
      if (target.protocol === 'kafka') return subscribeKafka(target, policy);
      if (target.protocol === 'mqtt') return subscribeMqtt(target, policy, signal);
      return subscribeSse(
        target,
        {
          allowLocalhost: options.allowLocalhost,
          ...(options.allowPrivateIps ? { allowPrivateIps: true } : {}),
        },
        undefined,
        signal
      );
    },
  };
}

/** Lists the workflow ids of a loaded document. */
export function arazzoWorkflowIds(loaded: LoadedArazzo): string[] {
  return (loaded.document.workflows ?? []).map((workflow) => workflow.workflowId);
}

/**
 * Runs one workflow of an Arazzo Description. HTTP steps go through the CLI's
 * HTTP executor (SSRF guard, header policy, timeouts); Kafka / MQTT steps
 * through the broker guard and the lazily loaded clients; SSE receive through
 * the CLI SSE executor. Each executed step is reported as a request result.
 */
export async function runArazzoWorkflow(
  file: string,
  options: ArazzoRunOptions,
  dependencies: ArazzoRunnerDependencies = defaultDependencies
): Promise<ArazzoRunOutcome> {
  const httpOptions = {
    allowLocalhost: options.allowLocalhost,
    ...(options.allowPrivateIps ? { allowPrivateIps: true } : {}),
  };
  const loaded = await loadArazzoFile(file, {
    ...(options.sourceOverrides ? { sourceOverrides: options.sourceOverrides } : {}),
    async fetchText(url) {
      const outcome = await dependencies.executeHttp(
        syntheticHttpRequest(`source ${url}`, 'GET', url, {
          Accept: 'application/yaml, application/json',
        }),
        {
          vars: {},
          literal: true,
          timeoutMs: options.timeoutMs,
          ...httpOptions,
          ...(options.signal ? { signal: options.signal } : {}),
        }
      );
      if (!outcome.passed || outcome.responseBody === undefined) {
        throw new Error(outcome.errorMessage ?? `HTTP ${outcome.status}`);
      }
      return outcome.responseBody;
    },
  });
  const issues = [...loaded.issues, ...validateArazzoDocument(loaded.document, loaded.sources)];
  const ids = arazzoWorkflowIds(loaded);
  const workflowId = options.workflowId ?? (ids.length === 1 ? ids[0] : undefined);
  if (workflowId === undefined) {
    throw new Error(`The document has ${ids.length} workflows; name one: ${ids.join(', ')}.`);
  }
  if (!ids.includes(workflowId)) {
    throw new Error(`Workflow '${workflowId}' does not exist; available: ${ids.join(', ')}.`);
  }
  if (blockingIssues(loaded.document, issues, workflowId).length > 0) {
    return { loaded, issues };
  }

  const transport = dependencies.transport ?? defaultTransport(options);
  const dispatcher: ArazzoDispatcher = {
    async http(call) {
      if (!HTTP_METHODS.has(call.method.toUpperCase())) {
        throw new Error(`HTTP method ${call.method} is not supported.`);
      }
      const outcome = await dependencies.executeHttp(
        syntheticHttpRequest(
          `${call.workflowId}/${call.stepId}`,
          call.method,
          call.url,
          call.headers,
          call.body
        ),
        {
          vars: {},
          literal: true,
          timeoutMs: call.timeoutMs ?? options.timeoutMs,
          ...httpOptions,
          signal: call.signal,
        }
      );
      if (outcome.status === 0 || outcome.responseBody === undefined) {
        if (outcome.errorMessage) throw new Error(outcome.errorMessage);
      }
      return {
        statusCode: outcome.status,
        headers: outcome.responseHeaders ?? {},
        body: outcome.responseBody ?? '',
      };
    },
    send: (target, message, signal) => transport.send(target, message, signal),
    subscribe: (target, signal) => transport.subscribe(target, signal),
  };

  const reporter = options.reporter;
  const startedAt = Date.now();
  const meta = {
    collectionName: loaded.document.info?.title ?? workflowId,
    collectionDir: dirname(loaded.path),
    startedAt,
  };
  await reporter?.onStart?.(meta);
  const ran = new Map<string, number>();
  const report = (step: ArazzoExecutionStep) => {
    const key = `${step.workflowId}/${step.stepId}`;
    const time = (ran.get(key) ?? 0) + 1;
    ran.set(key, time);
    return stepRunResult(step, time);
  };
  const pending: Promise<void>[] = [];
  const execution = await executeArazzoWorkflow({
    document: loaded.document,
    sources: loaded.sources,
    workflowId,
    inputs: options.inputs,
    ...(options.serverOverrides ? { serverOverrides: options.serverOverrides } : {}),
    dispatcher,
    timeoutMs: options.timeoutMs,
    ...(options.signal ? { signal: options.signal } : {}),
    onStep(step) {
      const result = report(step);
      if (reporter?.onRequestComplete)
        pending.push(Promise.resolve(reporter.onRequestComplete(result)));
    },
  });
  await Promise.all(pending);
  // Read again: a sub-workflow's failed steps are recovered only once its caller goes on.
  ran.clear();
  const results = execution.steps.map(report);
  const run: RunResult = {
    meta,
    durationMs: Date.now() - startedAt,
    requests: results,
    summary: {
      total: results.length,
      passed: results.filter((r) => r.passed).length,
      failed: results.filter((r) => !r.passed && !r.errorMessage).length,
      errored: results.filter((r) => r.errorMessage !== undefined).length,
    },
    ...(options.signal?.aborted ? { interrupted: true } : {}),
  };
  await reporter?.onEnd(run);
  return { loaded, issues, execution, run };
}
