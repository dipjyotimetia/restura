import { readFile } from 'node:fs/promises';
import {
  type AgentBundle,
  AgentBundleSchema,
  AgentRunner,
  type AgentRunnerDependencies,
  type AgentSuite,
  type AgentSuiteReport,
  AgentSuiteRunner,
  AgentSuiteSchema,
  type AgentTelemetryConfig,
  AgentTelemetryConfigSchema,
  type AgentToolResolver,
  AnthropicMessagesAdapter,
  applyAgentBundleBaseline,
  CHAT_WIRE_PROVIDERS,
  ChatWireProviderAdapter,
  type ChatWireProviderId,
  createAgentToolResolver,
  createFixtureToolSourceAdapter,
  createSandboxToolSourceAdapter,
  evaluateAgentBundleBaseline,
  isCiSafePolicy,
  migrateAgentSuite,
  OpenAiResponsesAdapter,
  ProviderRegistry,
  resolveModelPrice,
  type ToolSource,
} from '@shared/agent-lab';
import { createDefaultSandboxRegistry } from '@shared/agent-lab/sandbox-quickjs';
import type { Fetcher } from '@shared/protocol/types';
import type { Command } from 'commander';
import { writeReportFile } from '../reporters/writeReportFile.js';
import { resolveCliGrounding } from '../runner/agentGrounding.js';
import { AgentPreflightError } from '../runner/agentPreflightError.js';
import { exportCliAgentTelemetry, preflightCliTelemetry } from '../runner/agentTelemetry.js';
import { resolveCliAgentTools } from '../runner/agentTools.js';
import { loadCollection } from '../runner/collectionLoader.js';
import { loadEnv } from '../runner/envLoader.js';
import { executeHttp } from '../runner/executors/http.js';
import { guardedUndiciFetcher } from '../runner/undiciFetcher.js';
import { type AgentRuntimeManifest, AgentRuntimeManifestSchema } from './agentRuntime.js';

export interface AgentEvalOptions {
  output?: string;
  runtime?: string;
  env?: string;
  timeout?: string;
  allowLocalhost?: boolean;
  telemetryConfig?: string;
  /** Programmatic cancellation (the CLI wires SIGINT/SIGTERM to it). */
  signal?: AbortSignal;
}

export interface AgentEvalDependencies {
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
  /**
   * Test seam. When unset (the CLI), model calls dial through the DNS-level
   * SSRF guard; loopback / private answers (a private-link endpoint in the
   * runtime manifest) need `--allow-localhost`.
   */
  fetcher?: Fetcher;
  environment: Readonly<Record<string, string | undefined>>;
  loadEnvironment(path: string): Promise<Record<string, string>>;
  loadCollection: typeof loadCollection;
  executeHttp: typeof executeHttp;
}

const defaultDependencies: AgentEvalDependencies = {
  readText: (path) => readFile(path, 'utf8'),
  writeText: async (path, content) => {
    await writeReportFile(path, content);
  },
  environment: process.env,
  loadEnvironment: (path) => loadEnv(path, { expandEnvVars: true }),
  loadCollection,
  executeHttp,
};

const HEADLESS_PROVIDER_IDS = new Set<string>([
  'openai.responses',
  'anthropic.messages',
  ...Object.keys(CHAT_WIRE_PROVIDERS),
]);

export function preflightAgentSuite(
  suite: AgentSuite,
  toolResolver: AgentToolResolver = createAgentToolResolver(),
  runtime?: AgentRuntimeManifest
): void {
  for (const agent of suite.agents) {
    if (!HEADLESS_PROVIDER_IDS.has(agent.model.providerId)) {
      throw new Error(`headless provider adapter not registered: ${agent.model.providerId}`);
    }
    if (
      agent.model.providerId === 'azure.openai' &&
      !runtime?.providerEndpoints?.['azure.openai']
    ) {
      throw new Error(
        'azure.openai needs the Azure resource endpoint under providerEndpoints in the runtime manifest'
      );
    }
    if (agent.handoffs?.length) {
      throw new Error(
        `headless agent eval does not support handoffs (agent ${agent.id}); remove agents[].handoffs`
      );
    }
    if (agent.model.baseUrl) {
      throw new Error(
        'headless agent eval refuses suite baseUrl overrides; configure a trusted adapter plugin'
      );
    }
  }

  // A desktop profile may auto-approve writes; CI must never inherit that.
  // Suites with no profile pass, and only referenced profiles are applied.
  for (const agent of suite.agents) {
    const profile = agent.policyId
      ? suite.policies?.find((candidate) => candidate.id === agent.policyId)
      : undefined;
    if (profile && !isCiSafePolicy(profile)) {
      throw new Error(
        `policy profile ${profile.id} is not CI-safe: headless eval requires ciEligible: true and only read auto-approvals`
      );
    }
  }

  // Cost budgets and cost graders need a known price; otherwise every trial
  // would fail at run time (cost unknown) instead of being refused up front.
  const hasCostGrader = suite.graders.some((grader) => grader.kind === 'cost');
  for (const agent of suite.agents) {
    if (
      (hasCostGrader || agent.limits.maxCostUSD !== undefined) &&
      !resolveModelPrice(agent.model.providerId, agent.model.model, runtime?.modelPrices)
    ) {
      throw new Error(
        `cost budgets and cost graders need a known price, but ${agent.model.providerId} model ` +
          `${agent.model.model} (agent ${agent.id}) is unpriced; add it under modelPrices in the ` +
          'runtime manifest, or remove maxCostUSD and cost graders'
      );
    }
  }

  const modelCredentials = [
    ...suite.agents.map((agent) => agent.model.credential),
    ...suite.graders.flatMap((grader) =>
      grader.kind === 'judge' ? grader.judgeModels.map((model) => model.credential) : []
    ),
  ];
  if (modelCredentials.some((credential) => credential?.source === 'secret-handle')) {
    throw new Error('secret-handle credentials require the desktop keychain');
  }

  for (const agent of suite.agents) {
    for (const source of agent.tools) {
      if (source.kind === 'restura-request') {
        const allowed = runtime?.sources.some(
          (candidate) =>
            candidate.kind === 'collection' && candidate.requestIds.includes(source.requestId)
        );
        if (!allowed) {
          throw new Error(
            `request tool is not listed in the runtime manifest: ${source.requestId}`
          );
        }
      } else if (source.kind === 'mcp') {
        const mcp = runtime?.sources.find(
          (candidate) => candidate.kind === 'mcp' && candidate.id === source.connectionId
        );
        if (mcp?.kind !== 'mcp') {
          throw new Error(
            `MCP tool source is not listed in the runtime manifest: ${source.connectionId}`
          );
        }
        if (source.allowedTools?.some((tool) => !mcp.allowedTools.includes(tool))) {
          throw new Error(
            `MCP tool source exceeds the runtime manifest allowlist: ${source.connectionId}`
          );
        }
      } else if (source.kind === 'a2a') {
        const listed = runtime?.sources.some(
          (candidate) => candidate.kind === 'a2a' && candidate.endpoint === source.endpoint
        );
        if (!listed) {
          throw new Error(
            `A2A tool source is not listed in the runtime manifest: ${source.endpoint}`
          );
        }
      } else toolResolver.assertSupported([source]);
    }
  }
  if (suite.graders.some((grader) => grader.kind === 'judge')) {
    throw new Error('headless judge graders require a registered CLI judge adapter');
  }
}

export function agentEvalExitCode(value: AgentSuiteReport | Error): 0 | 1 | 2 {
  if (value instanceof Error) return 2;
  return value.status === 'passed' ? 0 : 1;
}

export interface AgentBundleEvaluation {
  report: AgentSuiteReport;
  gates: ReturnType<typeof evaluateAgentBundleBaseline>;
}

export function agentBundleExitCode(value: AgentBundleEvaluation | Error): 0 | 1 | 2 {
  if (value instanceof Error) return 2;
  return value.gates.some((gate) => !gate.passed) ? 1 : agentEvalExitCode(value.report);
}

async function runAgentSuite(
  suite: AgentSuite,
  dependencies: AgentEvalDependencies,
  toolResolver: AgentToolResolver,
  runtime: AgentRuntimeManifest | undefined,
  options: AgentEvalOptions
): Promise<AgentSuiteReport> {
  const variables = options.env ? await dependencies.loadEnvironment(options.env) : {};
  const timeoutMs = numericFlag('--timeout', options.timeout ?? '30000');
  const priceOverrides = runtime?.modelPrices ? { priceOverrides: runtime.modelPrices } : {};
  const allowLocal = Boolean(options.allowLocalhost);
  const fetcher = dependencies.fetcher ?? guardedUndiciFetcher(allowLocal, allowLocal);
  const providers = new ProviderRegistry([
    new OpenAiResponsesAdapter({ fetcher, ...priceOverrides }),
    new AnthropicMessagesAdapter({ fetcher, ...priceOverrides }),
    // Azure OpenAI, Gemini and Bedrock run over the same shared wire routes as desktop.
    ...(Object.keys(CHAT_WIRE_PROVIDERS) as ChatWireProviderId[]).map((id) => {
      const baseUrl = runtime?.providerEndpoints?.[id];
      return new ChatWireProviderAdapter({
        id,
        fetcher,
        ...(baseUrl ? { baseUrl } : {}),
        ...priceOverrides,
      });
    }),
  ]);
  // Tool-resolution refusals are invalid input (exit 2), but the runner records
  // a resolve error as a failed trial. Capture them and stop the suite so the
  // command can rethrow once the run unwinds (sessions disposed by the runner).
  const stop = new AbortController();
  const forwardAbort = (): void => stop.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', forwardAbort, { once: true });
  if (options.signal?.aborted) forwardAbort();
  let preflightFailure: AgentPreflightError | undefined;

  const resolveSourceTools: AgentRunnerDependencies['resolveTools'] = async (sources, signal) => {
    const isRuntimeSource = (source: ToolSource): boolean =>
      source.kind === 'restura-request' || source.kind === 'mcp' || source.kind === 'a2a';
    const runtimeSources = sources.filter(isRuntimeSource);
    const adapterSources = sources.filter((source) => !isRuntimeSource(source));
    const adapterTools = await toolResolver.resolve(adapterSources, signal);
    if (runtimeSources.length === 0) return adapterTools;
    if (!runtime) throw new Error('headless tool sources require a runtime manifest');
    const resolved = await resolveCliAgentTools(
      runtimeSources,
      runtime,
      {
        variables,
        environment: dependencies.environment,
        timeoutMs,
        allowLocalhost: Boolean(options.allowLocalhost),
        ...(signal ? { signal } : {}),
      },
      { loadCollection: dependencies.loadCollection, executeHttp: dependencies.executeHttp }
    );
    return {
      tools: [...adapterTools, ...resolved.tools],
      dispose: resolved.dispose,
    };
  };

  const runner = new AgentRunner({
    providers,
    async resolveCredential(ref) {
      if (!ref) return undefined;
      if (ref.source !== 'env')
        throw new Error('secret-handle credentials require the desktop keychain');
      return dependencies.environment[ref.name];
    },
    async resolveTools(sources, signal) {
      try {
        return await resolveSourceTools(sources, signal);
      } catch (error) {
        if (error instanceof AgentPreflightError) {
          preflightFailure ??= error;
          stop.abort(error);
        }
        throw error;
      }
    },
    async resolveGrounding(selection, signal) {
      if (!runtime) throw new Error('headless grounding requires a runtime manifest');
      return resolveCliGrounding(
        selection,
        runtime,
        {
          environment: dependencies.environment,
          allowLocalhost: Boolean(options.allowLocalhost),
          timeoutMs,
          ...(signal ? { signal } : {}),
        },
        { loadCollection: dependencies.loadCollection }
      );
    },
  });
  try {
    const report = await new AgentSuiteRunner({ run: (request) => runner.run(request) }).run({
      suite,
      signal: stop.signal,
    });
    if (preflightFailure) throw preflightFailure;
    return report;
  } finally {
    options.signal?.removeEventListener('abort', forwardAbort);
  }
}

export async function evaluateAgentSuite(
  suitePath: string,
  options: AgentEvalOptions = {},
  dependencies: AgentEvalDependencies = defaultDependencies
): Promise<AgentSuiteReport> {
  const suite = migrateAgentSuite(
    AgentSuiteSchema.parse(JSON.parse(await dependencies.readText(suitePath)))
  );
  const runtime = options.runtime
    ? AgentRuntimeManifestSchema.parse(JSON.parse(await dependencies.readText(options.runtime)))
    : undefined;
  const toolResolver = createAgentToolResolver([
    createSandboxToolSourceAdapter(createDefaultSandboxRegistry()),
  ]);
  preflightAgentSuite(suite, toolResolver, runtime);
  await preflightTelemetryEndpoint(options, dependencies);
  const report = await runAgentSuite(suite, dependencies, toolResolver, runtime, options);
  await exportTelemetryIfConfigured(report, options, dependencies);
  if (options.output)
    await dependencies.writeText(options.output, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

export async function evaluateAgentBundle(
  bundlePath: string,
  options: AgentEvalOptions = {},
  dependencies: AgentEvalDependencies = defaultDependencies
): Promise<AgentBundleEvaluation> {
  const bundle: AgentBundle = AgentBundleSchema.parse(
    JSON.parse(await dependencies.readText(bundlePath))
  );
  const suite = migrateAgentSuite(bundle.suite);
  const runtime = options.runtime
    ? AgentRuntimeManifestSchema.parse(JSON.parse(await dependencies.readText(options.runtime)))
    : undefined;
  const toolResolver = createAgentToolResolver([
    createFixtureToolSourceAdapter(bundle.fixtures),
    createSandboxToolSourceAdapter(createDefaultSandboxRegistry()),
  ]);
  preflightAgentSuite(suite, toolResolver, runtime);
  await preflightTelemetryEndpoint(options, dependencies);
  const report = await runAgentSuite(suite, dependencies, toolResolver, runtime, options);
  await exportTelemetryIfConfigured(report, options, dependencies);
  const gates = evaluateAgentBundleBaseline(bundle, report);
  const result = { report: applyAgentBundleBaseline(report, gates), gates };
  if (options.output)
    await dependencies.writeText(options.output, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

export function registerAgentCommand(program: Command): void {
  program
    .command('agent')
    .description('Run versioned agent suites in CI')
    .command('eval')
    .argument('<suite>', 'Path to an Agent Suite v2/v3 or Agent Bundle v1 JSON file')
    .option('--output <file>', 'Write the full JSON trace report to a file')
    .option('--runtime <file>', 'Runtime manifest binding selected saved HTTP and MCP sources')
    .option('--env <file>', 'Path to env file (json or yaml) used by saved requests')
    .option('--timeout <ms>', 'Per saved HTTP request timeout', '30000')
    .option('--allow-localhost', 'Permit localhost saved request targets (off by default)', false)
    .option(
      '--telemetry-config <file>',
      'Metadata-only Langfuse or OTLP telemetry configuration; credentials must be environment references'
    )
    .action(async (suitePath: string, options: AgentEvalOptions) => {
      process.exitCode = await runAgentEval(suitePath, options);
    });
}

/** Run one suite or bundle and return the process exit code (0 pass, 1 evaluated failure, 2 invalid input). */
export async function runAgentEval(
  suitePath: string,
  options: AgentEvalOptions = {},
  dependencies: AgentEvalDependencies = defaultDependencies
): Promise<0 | 1 | 2> {
  // Ctrl-C / SIGTERM cancel the run cooperatively so the runner can close MCP
  // sessions and the partial report is still written (exit 1: cancelled).
  const interrupt = new AbortController();
  const onSignal = (signal: NodeJS.Signals): void =>
    interrupt.abort(new Error(`${signal} received`));
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    options = { ...options, signal: interrupt.signal };
    const input: unknown = JSON.parse(await dependencies.readText(suitePath));
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new Error(`${suitePath} must contain a JSON object (an agent suite or bundle)`);
    }
    if ('suite' in input && 'fixtures' in input) {
      const result = await evaluateAgentBundle(suitePath, options, dependencies);
      process.stdout.write(
        `${JSON.stringify({ ...result.report.summary, gates: result.gates })}\n`
      );
      return agentBundleExitCode(result);
    }
    const report = await evaluateAgentSuite(suitePath, options, dependencies);
    process.stdout.write(`${JSON.stringify(report.summary)}\n`);
    return agentEvalExitCode(report);
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    return agentEvalExitCode(error instanceof Error ? error : new Error(String(error)));
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

/** A refused collector endpoint is invalid input: fail (exit 2) before any model call. */
async function preflightTelemetryEndpoint(
  options: AgentEvalOptions,
  dependencies: AgentEvalDependencies
): Promise<void> {
  if (!options.telemetryConfig) return;
  let config: AgentTelemetryConfig;
  try {
    config = AgentTelemetryConfigSchema.parse(
      JSON.parse(await dependencies.readText(options.telemetryConfig))
    );
  } catch {
    return; // unreadable/invalid config keeps the existing export-time "skipped" handling
  }
  await preflightCliTelemetry(config);
}

async function exportTelemetryIfConfigured(
  report: AgentSuiteReport,
  options: AgentEvalOptions,
  dependencies: AgentEvalDependencies
): Promise<void> {
  if (!options.telemetryConfig) return;
  try {
    const config = AgentTelemetryConfigSchema.parse(
      JSON.parse(await dependencies.readText(options.telemetryConfig))
    );
    await exportCliAgentTelemetry(report, config, dependencies.environment);
  } catch (error) {
    console.error(
      `telemetry export skipped: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function numericFlag(name: string, value: string): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1) {
    throw new Error(`${name} expects a positive number, got: ${value}`);
  }
  return number;
}
