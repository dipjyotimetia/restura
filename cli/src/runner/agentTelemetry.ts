import { LangfuseSpanProcessor } from '@langfuse/otel';
import { context, trace as otelTrace, SpanKind } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import {
  type AgentSuiteReport,
  type AgentTelemetryConfig,
  projectTraceForTelemetry,
  type TelemetryTrace,
} from '@shared/agent-lab';
import { LANGFUSE_SPAN_LIMITS, langfuseOtlp } from '@shared/agent-lab/langfuse-otlp';
import { resolveNodeEnvProxy } from '@shared/protocol/env-proxy';
import { validateURL } from '@shared/protocol/url-validation';

import { envProxyAgent } from './envProxy.js';
import { createPinnedLookup, resolvePinnedMcpAddress } from './pinnedMcpFetch.js';

const SCOPE = 'restura.agent-lab';

export interface PinnedTelemetryEndpoint {
  host: string;
  ip: string;
}

/**
 * Resolve the collector once and validate every record (same guard and pin
 * helpers as the MCP transport). Loopback is allowed only for an explicit
 * loopback collector (`localhost` / `127.0.0.1` / `[::1]`), never for a
 * hostname that merely resolves there.
 */
export async function pinCliTelemetryEndpoint(endpoint: string): Promise<PinnedTelemetryEndpoint> {
  const { hostname } = new URL(endpoint);
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  try {
    return await resolvePinnedMcpAddress(endpoint, loopback);
  } catch (error) {
    throw new Error(
      `telemetry endpoint ${hostname} refused: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/** Fail before the run when an enabled telemetry endpoint would be refused. */
export async function preflightCliTelemetry(config: AgentTelemetryConfig): Promise<void> {
  if (!config.enabled) return;
  await otlpAgentOptions(config.target === 'langfuse' ? config.baseUrl : config.endpoint);
}

type OtlpAgentOptions = NonNullable<
  ConstructorParameters<typeof OTLPTraceExporter>[0]
>['httpAgentOptions'];

/** The collector's transport: `HTTP(S)_PROXY`, or a direct pinned dial. */
async function otlpAgentOptions(endpoint: string): Promise<OtlpAgentOptions> {
  const target = new URL(endpoint);
  if (resolveNodeEnvProxy(target, process.env)) {
    // The proxy resolves the name, so only the URL itself can be checked.
    const checked = validateURL(endpoint);
    if (!checked.valid)
      throw new Error(`telemetry endpoint ${target.hostname} refused: ${checked.error}`);
    return () => envProxyAgent(target.protocol === 'http:' ? 'http:' : 'https:');
  }
  const pinned = await pinCliTelemetryEndpoint(endpoint);
  return { lookup: createPinnedLookup(pinned.host, pinned.ip) };
}

export async function exportCliAgentTelemetry(
  report: AgentSuiteReport,
  config: AgentTelemetryConfig,
  environment: Readonly<Record<string, string | undefined>>
): Promise<void> {
  if (!config.enabled) return;
  const resolve = (
    ref: { source: 'env'; name: string } | { source: 'secret-handle'; id: string }
  ) => {
    if (ref.source !== 'env')
      throw new Error('CLI telemetry credentials must use environment references');
    const value = environment[ref.name];
    if (!value)
      throw new Error(`Telemetry credential environment variable is not set: ${ref.name}`);
    return value;
  };
  // Guard + pin before anything can connect.
  const httpAgentOptions = await otlpAgentOptions(
    config.target === 'langfuse' ? config.baseUrl : config.endpoint
  );
  const processor =
    config.target === 'langfuse'
      ? new LangfuseSpanProcessor({
          publicKey: resolve(config.publicKey),
          secretKey: resolve(config.secretKey),
          baseUrl: config.baseUrl,
          exporter: new OTLPTraceExporter({
            ...langfuseOtlp(config.baseUrl, resolve(config.publicKey), resolve(config.secretKey)),
            httpAgentOptions,
          }),
          environment: config.environment,
          mediaUploadEnabled: false,
          shouldExportSpan: ({ otelSpan }) => otelSpan.instrumentationScope.name === SCOPE,
        })
      : new BatchSpanProcessor(
          new OTLPTraceExporter({
            url: config.endpoint,
            httpAgentOptions,
            ...(config.auth.mode === 'bearer'
              ? { headers: { Authorization: `Bearer ${resolve(config.auth.token)}` } }
              : {}),
          })
        );
  const provider = new NodeTracerProvider({
    spanProcessors: [processor],
    spanLimits: LANGFUSE_SPAN_LIMITS,
  });
  const tracer = provider.getTracer(SCOPE, '1');
  try {
    for (const result of report.results) emitTrace(tracer, projectTraceForTelemetry(result.trace));
    await provider.forceFlush();
  } finally {
    await provider.shutdown();
  }
}

function emitTrace(
  tracer: ReturnType<NodeTracerProvider['getTracer']>,
  trace: TelemetryTrace
): void {
  const root = tracer.startSpan(`agent ${trace.agentId}`, {
    kind: SpanKind.INTERNAL,
    startTime: trace.startedAt,
  });
  root.setAttributes({
    'openinference.span.kind': 'AGENT',
    'agent.id': trace.agentId,
    'eval.suite.id': trace.suiteId,
    'eval.task.id': trace.taskId,
    'eval.trial': trace.trial,
  });
  const parent = otelTrace.setSpan(context.active(), root);
  for (const event of trace.events) {
    if (
      event.type !== 'model.completed' &&
      event.type !== 'model.failed' &&
      event.type !== 'tool.completed' &&
      event.type !== 'tool.failed'
    )
      continue;
    const model = event.type === 'model.completed' || event.type === 'model.failed';
    const span = tracer.startSpan(
      model ? `model ${event.model}` : `tool ${event.toolName}`,
      { kind: SpanKind.CLIENT, startTime: event.timestamp - event.durationMs },
      parent
    );
    span.setAttributes(
      model
        ? {
            'openinference.span.kind': 'LLM',
            'gen_ai.system': event.providerId,
            'gen_ai.request.model': event.model,
            ...(event.type === 'model.completed' && event.usage
              ? {
                  'gen_ai.usage.input_tokens': event.usage.inputTokens,
                  'gen_ai.usage.output_tokens': event.usage.outputTokens,
                }
              : {}),
          }
        : { 'openinference.span.kind': 'TOOL', 'tool.name': event.toolName }
    );
    span.end(event.timestamp);
  }
  root.end(trace.finishedAt ?? trace.startedAt);
}
