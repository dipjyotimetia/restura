import { readFile } from 'node:fs/promises';
import { knownCostUSD } from '@shared/agent-lab';
import { batchBlocker, type EvalModelPort, runEvalCore } from '@shared/ai-lab/evalCore';
import { type EvalEndpoint, type EvalFile, EvalFileSchema } from '@shared/ai-lab/evalFile';
import { evalPassOutcome } from '@shared/ai-lab/evalPassThreshold';
import { selfJudgingScorer } from '@shared/ai-lab/judgePolicy';
import { summarizeVars } from '@shared/ai-lab/summarizeVars';
import type { EvalCellResult, ModelRef } from '@shared/ai-lab/types';
import { runToCompletion } from '@shared/protocol/ai/ai-complete';
import { BATCH_PRICE_FACTOR } from '@shared/protocol/ai/batch-results';
import { resolveBaseUrl } from '@shared/protocol/ai/provider-routes';
import { getProviderModule } from '@shared/protocol/ai/providers';
import { effectiveRawMode } from '@shared/protocol/ai/redaction';
import { hasStaticPricing, isLocalProvider, type Usage } from '@shared/protocol/ai/types';
import type { Fetcher } from '@shared/protocol/types';
import { validateURL } from '@shared/protocol/url-validation';
import { runScriptScorer } from '@shared/scripts/eval-script-scorer';
import { runScriptInProcess } from '@shared/scripts/run-script';
import type { Command } from 'commander';
import { escapeXml } from '../reporters/junit.js';
import { writeReportFile } from '../reporters/writeReportFile.js';
import { guardedUndiciFetcher } from '../runner/undiciFetcher.js';
import { cliBatchTransport } from './evalBatch.js';

export interface EvalRunOptions {
  output?: string;
  junit?: string;
  /** USD ceiling across every model and judge call. */
  maxCost?: string;
  /** Run only the train or test split. */
  split?: string;
  concurrency?: string;
  allowLocalhost?: boolean;
  /** Send Anthropic and OpenAI calls through their batch APIs (also set by the file). */
  batch?: boolean;
  signal?: AbortSignal;
}

export interface EvalRunDependencies {
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
  /**
   * Test seam. When unset (the CLI), model calls dial through the DNS-level
   * SSRF guard: every resolved address is checked, and loopback / private
   * answers pass only for a local-runtime endpoint with `--allow-localhost`,
   * matching the preflight's URL check.
   */
  fetcher?: Fetcher;
  environment: Readonly<Record<string, string | undefined>>;
  /** Test seam: delay between batch status checks. */
  batchPollMs?: number;
}

const defaultDependencies: EvalRunDependencies = {
  readText: (path) => readFile(path, 'utf8'),
  writeText: (path, content) => writeReportFile(path, content),
  environment: process.env,
};

export interface ResolvedEvalEndpoint {
  endpoint: EvalEndpoint;
  apiKey: string;
  /** Whether the outgoing-secret check is skipped for this endpoint's calls. */
  rawMode: boolean;
  /** Loopback / private addresses allowed (local runtime with `--allow-localhost`). */
  allowLocal: boolean;
}

export type EvalRunStatus = 'passed' | 'failed' | 'cancelled';

export interface EvalRunReport {
  kind: 'restura.eval.report';
  schemaVersion: 1;
  name: string;
  status: EvalRunStatus;
  reason?: string;
  passThreshold: number;
  passed: number;
  scored: number;
  passRate: number;
  totalCells: number;
  /** Known spend across model and judge calls (USD). */
  costUSD: number;
  /** Calls whose cost could not be priced. */
  unpricedCalls: number;
  /** Batch mode: batchable models answered through a provider batch API (latency not measured). */
  batched?: true;
  startedAt: string;
  finishedAt: string;
  cells: EvalCellResult[];
}

/** Invalid input: refused before any model call (exit 2). */
export class EvalPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvalPreflightError';
  }
}

class BudgetExceededError extends Error {
  constructor(spent: number, max: number) {
    super(`cost budget exceeded: $${spent.toFixed(4)} spent, budget $${max}`);
    this.name = 'BudgetExceededError';
  }
}

class CostUnknownError extends Error {
  constructor(model: ModelRef) {
    super(
      `cost unknown: ${model.model} reported no usage (or usage with no known rate), so --max-cost cannot be enforced`
    );
    this.name = 'CostUnknownError';
  }
}

function numberFlag(name: string, raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim() === '' ? Number.NaN : Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new EvalPreflightError(`${name} must be a non-negative number`);
  }
  return value;
}

function modelPriceFor(file: EvalFile, endpoint: EvalEndpoint, model: string) {
  const override =
    file.modelPrices && Object.hasOwn(file.modelPrices, model)
      ? file.modelPrices[model]
      : undefined;
  if (override) return override;
  if (!hasStaticPricing(endpoint.provider)) return undefined;
  return getProviderModule(endpoint.provider).models.find((candidate) => candidate.id === model);
}

/** Every model the run calls: those under test and every judge. */
function calledModels(file: EvalFile): ModelRef[] {
  return [
    ...file.models,
    ...file.scorers.flatMap((scorer) =>
      scorer.kind === 'judge' || scorer.kind === 'pairwise' ? [scorer.judgeModel] : []
    ),
  ];
}

/**
 * Refuse anything that would only fail at run time, before a single model
 * call: unknown or keyless endpoints, unsafe base URLs, self-judging, budgets
 * over unpriced models, and the desktop-only http-exec target.
 */
export function preflightEvalFile(
  file: EvalFile,
  options: {
    environment: EvalRunDependencies['environment'];
    maxCost?: number;
    allowLocalhost: boolean;
  }
): Map<string, ResolvedEvalEndpoint> {
  if (file.scorers.length === 0) {
    throw new EvalPreflightError('the eval has no scorers, so nothing would be evaluated');
  }
  if (file.target?.kind === 'http-exec') {
    throw new EvalPreflightError(
      'the http-exec target runs on desktop only (it executes requests through the app request executor)'
    );
  }
  const selfJudging = selfJudgingScorer(file.scorers, file.models);
  if (selfJudging) {
    throw new EvalPreflightError(
      `scorer ${selfJudging.id} judges with a model under test (${selfJudging.judgeModel.model}); pick a different judge`
    );
  }

  const resolved = new Map<string, ResolvedEvalEndpoint>();
  // Only endpoints the run calls need credentials; unused ones are ignored.
  const referenced = new Set(calledModels(file).map((model) => model.providerConfigId));
  for (const id of referenced) {
    const endpoint = file.endpoints[id]!;
    const local = isLocalProvider(endpoint.provider);
    if (
      (endpoint.provider === 'azure-openai' || endpoint.provider === 'openai-compatible') &&
      !endpoint.baseUrl
    ) {
      throw new EvalPreflightError(`endpoint ${id} (${endpoint.provider}) needs a baseUrl`);
    }
    const url = resolveBaseUrl(endpoint.provider, endpoint.baseUrl);
    if (!local && !url.startsWith('https://')) {
      throw new EvalPreflightError(`endpoint ${id} must use https`);
    }
    const allowLocal = local && options.allowLocalhost;
    const checked = validateURL(url, { allowLocalhost: allowLocal, allowPrivateIPs: allowLocal });
    if (!checked.valid) {
      throw new EvalPreflightError(
        `endpoint ${id} base URL rejected: ${checked.error}${local ? ' (pass --allow-localhost for a local runtime)' : ''}`
      );
    }
    let apiKey = '';
    if (endpoint.credentialEnv) {
      apiKey = options.environment[endpoint.credentialEnv] ?? '';
      if (!apiKey) {
        throw new EvalPreflightError(
          `endpoint ${id} needs environment variable ${endpoint.credentialEnv}`
        );
      }
    } else if (!local) {
      throw new EvalPreflightError(`endpoint ${id} (${endpoint.provider}) needs credentialEnv`);
    }
    // Same decision as desktop (`effectiveRawMode`): only a local-runtime kind
    // whose validated address is loopback / RFC1918 skips the outgoing-secret
    // check. The CLI does not pin a DNS answer, so the address is the URL's
    // validated host: a hostname that is not a loopback / private literal
    // (`openai-compatible` -> api.groq.com) is a cloud call and keeps the check.
    const rawMode = effectiveRawMode(false, endpoint.provider, new URL(url).hostname);
    resolved.set(id, { endpoint, apiKey, rawMode, allowLocal });
  }

  if (options.maxCost !== undefined) {
    for (const model of calledModels(file)) {
      const endpoint = file.endpoints[model.providerConfigId]!;
      if (endpoint.provider !== 'ollama' && !modelPriceFor(file, endpoint, model.model)) {
        throw new EvalPreflightError(
          `--max-cost needs a known price, but ${endpoint.provider} model ${model.model} is unpriced; add it under modelPrices`
        );
      }
    }
  }
  return resolved;
}

const CREDENTIAL_HANDLE = 'eval-credential';

function cliEvalPort(
  file: EvalFile,
  endpoints: Map<string, ResolvedEvalEndpoint>,
  fetcher: Fetcher | undefined,
  spend: { costUSD: number; unpricedCalls: number; maxCost?: number; abort(reason: unknown): void },
  batchPollMs?: number
): EvalModelPort {
  const costOf = (model: ModelRef, usage: Usage | undefined): number | null => {
    const resolved = endpoints.get(model.providerConfigId);
    if (!resolved) return null;
    if (resolved.endpoint.provider === 'ollama') return 0;
    if (!usage) return null;
    const override = file.modelPrices?.[model.model];
    if (override) {
      const cacheRead = usage.cacheReadTokens ?? 0;
      const cacheWrite = usage.cacheWriteTokens ?? 0;
      const cost = knownCostUSD(override, {
        input: usage.promptTokens - cacheRead - cacheWrite,
        cacheRead,
        cacheWrite,
        output: usage.completionTokens,
      });
      if (cost === undefined) return null;
      // Batch APIs bill at a discount; the override is the live price.
      return usage.batched ? cost * BATCH_PRICE_FACTOR : cost;
    }
    // An unpriced model is unknown cost, never $0 — a cost scorer must not pass it.
    if (usage.costUnknown) return null;
    return hasStaticPricing(resolved.endpoint.provider) ? usage.estimatedCostUSD : null;
  };
  // With a budget, model calls run one at a time: a call starts only after the
  // previous one's cost is counted, so --concurrency cannot start calls the
  // budget no longer covers (at most the call that crosses it is spent).
  let budgetQueue: Promise<void> = Promise.resolve();
  const underBudget = async <T>(call: () => Promise<T>): Promise<T> => {
    if (spend.maxCost === undefined) return call();
    const previous = budgetQueue;
    let release = (): void => {};
    budgetQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await call();
    } finally {
      release();
    }
  };
  return {
    has: (model) => endpoints.has(model.providerConfigId),
    provider: (model) => endpoints.get(model.providerConfigId)?.endpoint.provider,
    complete: (model, messages, { tools, effort, responseSchema, signal }) =>
      underBudget(async () => {
        if (spend.maxCost !== undefined && spend.costUSD >= spend.maxCost) {
          const error = new BudgetExceededError(spend.costUSD, spend.maxCost);
          spend.abort(error);
          throw error;
        }
        const resolved = endpoints.get(model.providerConfigId);
        if (!resolved) throw new Error(`no endpoint configured for ${model.providerConfigId}`);
        const { endpoint, apiKey, rawMode, allowLocal } = resolved;
        const result = await runToCompletion(
          {
            provider: endpoint.provider,
            model: model.model,
            messages,
            apiKeyHandleId: apiKey ? CREDENTIAL_HANDLE : '',
            // Decided at preflight from the validated address (effectiveRawMode).
            rawMode,
            ...(endpoint.baseUrl ? { baseUrlOverride: endpoint.baseUrl } : {}),
            ...(tools ? { tools } : {}),
            ...(effort ? { effort } : {}),
            ...(responseSchema ? { responseSchema } : {}),
            signal,
          },
          fetcher ?? guardedUndiciFetcher(allowLocal, allowLocal),
          async (handle) => (handle === CREDENTIAL_HANDLE ? apiKey : undefined)
        );
        if (result.ok) {
          const cost = costOf(model, result.usage);
          if (cost === null) {
            spend.unpricedCalls += 1;
            // A budget cannot be enforced on spend it cannot see: stop, never guess.
            if (spend.maxCost !== undefined) {
              const error = new CostUnknownError(model);
              spend.abort(error);
              throw error;
            }
          } else spend.costUSD += cost;
        }
        return result;
      }),
    cost: costOf,
    ...(batchPollMs !== undefined ? { batchPollMs } : {}),
    // Batched answers are counted when they land; --max-cost refuses batch mode
    // at preflight because a submitted batch cannot be stopped call by call.
    batch: (model, options) =>
      cliBatchTransport(
        endpoints.get(model.providerConfigId),
        model.model,
        options,
        fetcher,
        (result) => {
          const cost = costOf(model, result.usage);
          if (cost === null) spend.unpricedCalls += 1;
          else spend.costUSD += cost;
        }
      ),
  };
}

/** Parse, preflight and run an eval file; writes the requested reports. */
export async function evaluateEvalFile(
  path: string,
  options: EvalRunOptions = {},
  dependencies: EvalRunDependencies = defaultDependencies
): Promise<EvalRunReport> {
  let file: EvalFile;
  try {
    file = EvalFileSchema.parse(JSON.parse(await dependencies.readText(path)));
  } catch (error) {
    throw new EvalPreflightError(
      `invalid eval file: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const maxCost = numberFlag('--max-cost', options.maxCost);
  const concurrency = numberFlag('--concurrency', options.concurrency);
  if (options.split !== undefined && options.split !== 'train' && options.split !== 'test') {
    throw new EvalPreflightError('--split must be train or test');
  }
  const cases = options.split
    ? file.dataset.cases.filter((c) => (c.split ?? 'train') === options.split)
    : file.dataset.cases;
  if (cases.length === 0) throw new EvalPreflightError('no dataset cases match the selected split');
  const batch = Boolean(options.batch || file.batch);
  if (batch && maxCost !== undefined) {
    throw new EvalPreflightError(
      '--max-cost cannot bound batch mode: a submitted batch is billed as a whole'
    );
  }
  const blocked = batch ? batchBlocker(file.scorers) : null;
  if (blocked) throw new EvalPreflightError(blocked);
  const endpoints = preflightEvalFile(file, {
    environment: dependencies.environment,
    ...(maxCost !== undefined ? { maxCost } : {}),
    allowLocalhost: Boolean(options.allowLocalhost),
  });

  const controller = new AbortController();
  const forward = (): void => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', forward, { once: true });
  if (options.signal?.aborted) forward();
  const spend = {
    costUSD: 0,
    unpricedCalls: 0,
    ...(maxCost !== undefined ? { maxCost } : {}),
    abort: (reason: unknown) => controller.abort(reason),
  };

  const startedAt = new Date();
  let cells: EvalCellResult[] = [];
  let interruption: string | undefined;
  try {
    cells = await runEvalCore(
      {
        prompt: file.prompt,
        dataset: { cases },
        models: file.models,
        scorers: file.scorers,
        concurrency: Math.max(1, Math.min(32, Math.floor(concurrency ?? file.concurrency))),
        port: cliEvalPort(file, endpoints, dependencies.fetcher, spend, dependencies.batchPollMs),
        runScript: (args) => runScriptScorer(args, runScriptInProcess),
        ...(file.tools ? { tools: file.tools } : {}),
        ...(file.effort ? { effort: file.effort } : {}),
        ...(batch ? { batch: true } : {}),
      },
      (progress) => {
        cells = [...progress.cells];
      },
      controller.signal
    );
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    const reason = controller.signal.reason;
    interruption = reason instanceof Error ? reason.message : 'interrupted';
  } finally {
    options.signal?.removeEventListener('abort', forward);
  }
  if (!interruption && controller.signal.aborted) {
    const reason = controller.signal.reason;
    interruption = reason instanceof Error ? reason.message : 'interrupted';
  }

  const outcome = evalPassOutcome(cells, file.passThreshold);
  const status: EvalRunStatus = interruption
    ? 'cancelled'
    : outcome.status === 'passed'
      ? 'passed'
      : 'failed';
  const reason = interruption ?? outcome.reason;
  const report: EvalRunReport = {
    kind: 'restura.eval.report',
    schemaVersion: 1,
    name: file.name,
    status,
    ...(reason ? { reason } : {}),
    passThreshold: file.passThreshold,
    passed: outcome.passed,
    scored: outcome.scored,
    passRate: outcome.scored ? outcome.passed / outcome.scored : 0,
    totalCells: cases.length * file.models.length,
    costUSD: spend.costUSD,
    unpricedCalls: spend.unpricedCalls,
    ...(batch ? { batched: true as const } : {}),
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    cells,
  };
  if (options.output) {
    await dependencies.writeText(options.output, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (options.junit) {
    await dependencies.writeText(options.junit, renderEvalJUnit(report, file));
  }
  return report;
}

/** The app names cases and scorers by UUID; a file written by hand uses real names. */
const GENERATED_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The case's own id, or its number and variables, as the app's report shows it. */
function caseName(id: string, file: EvalFile): string {
  const index = file.dataset.cases.findIndex((item) => item.id === id);
  if (index < 0 || !GENERATED_ID.test(id)) return id;
  const vars = summarizeVars(file.dataset.cases[index]?.vars ?? {}, 2, 20);
  return `Case ${index + 1}${vars ? ` — ${vars}` : ''}`;
}

/** One `<testcase>` per case × model cell; scorer failures are `<failure>`, call errors `<error>`. */
export function renderEvalJUnit(report: EvalRunReport, file: EvalFile): string {
  const label = (model: ModelRef) => {
    const endpoint = file.endpoints[model.providerConfigId];
    return `${endpoint?.label ?? model.providerConfigId}/${model.model}`;
  };
  const cases = report.cells.map((cell) => {
    const attrs = `classname="${escapeXml(label(cell.modelRef))}" name="${escapeXml(caseName(cell.caseId, file))}" time="${(cell.latencyMs / 1000).toFixed(3)}"`;
    if (cell.error) {
      return `    <testcase ${attrs}><error message="${escapeXml(cell.error)}">${escapeXml(cell.error)}</error></testcase>`;
    }
    if (cell.notEvaluated) return `    <testcase ${attrs}><skipped/></testcase>`;
    if (!cell.passed) {
      const failed = cell.scores.filter((score) => !score.passed);
      const detail = failed
        .map(
          (score) =>
            `${GENERATED_ID.test(score.scorerId) ? score.kind : `${score.scorerId} (${score.kind})`}${score.detail ? `: ${score.detail}` : ''}`
        )
        .join('\n');
      return `    <testcase ${attrs}><failure message="${escapeXml(`${failed.length} scorer(s) failed`)}">${escapeXml(detail)}</failure></testcase>`;
    }
    return `    <testcase ${attrs}/>`;
  });
  const failures = report.cells.filter(
    (cell) => !cell.error && !cell.notEvaluated && !cell.passed
  ).length;
  const errors = report.cells.filter((cell) => cell.error).length;
  const skipped = report.cells.filter((cell) => cell.notEvaluated).length;
  const time = report.cells.reduce((total, cell) => total + cell.latencyMs, 0) / 1000;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="restura eval" tests="${report.cells.length}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="${time.toFixed(3)}">`,
    `  <testsuite name="${escapeXml(report.name)}" tests="${report.cells.length}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="${time.toFixed(3)}">`,
    `    <properties><property name="status" value="${report.status}"/><property name="passRate" value="${report.passRate.toFixed(4)}"/><property name="passThreshold" value="${report.passThreshold}"/></properties>`,
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}

export function evalRunExitCode(value: EvalRunReport | Error): 0 | 1 | 2 {
  if (value instanceof EvalPreflightError) return 2;
  if (value instanceof Error) return 2;
  return value.status === 'passed' ? 0 : 1;
}

/** Run one eval file and return the exit code (0 pass, 1 below threshold/cancelled, 2 invalid input). */
export async function runEvalCommand(
  path: string,
  options: EvalRunOptions = {},
  dependencies: EvalRunDependencies = defaultDependencies
): Promise<0 | 1 | 2> {
  // Ctrl-C / SIGTERM stop dispatching cells; the partial report is still written.
  const interrupt = new AbortController();
  const onSignal = (signal: NodeJS.Signals): void =>
    interrupt.abort(new Error(`${signal} received`));
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const report = await evaluateEvalFile(
      path,
      { ...options, signal: interrupt.signal },
      dependencies
    );
    const { cells: _cells, ...summary } = report;
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    return evalRunExitCode(report);
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    return evalRunExitCode(error instanceof Error ? error : new Error(String(error)));
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

export function registerEvalCommand(program: Command): void {
  program
    .command('eval')
    .description('Run AI Lab dataset evals in CI')
    .command('run')
    .argument('<eval>', 'Path to a restura.eval v1 JSON file (AI Lab → Evals → Export for CLI)')
    .option('--output <file>', 'Write the full JSON report (every cell and score) to a file')
    .option('--junit <file>', 'Write a JUnit XML report (one test case per case × model)')
    .option('--max-cost <usd>', 'Stop once model + judge spend reaches this many USD (exit 1)')
    .option('--split <split>', 'Run only the train or test cases')
    .option('--concurrency <n>', 'Override the eval file concurrency (1-32)')
    .option(
      '--batch',
      'Send Anthropic and OpenAI calls through their batch APIs (half price; minutes to hours)'
    )
    .option(
      '--allow-localhost',
      'Permit local runtime endpoints (Ollama, OpenAI-compatible)',
      false
    )
    .action(async (evalPath: string, options: EvalRunOptions) => {
      process.exitCode = await runEvalCommand(evalPath, options);
    });
}
