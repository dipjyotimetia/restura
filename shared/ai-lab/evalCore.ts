// Runtime-neutral dataset-eval core: case × model cells through a bounded
// pool, retry on transient failures, scoring, judges and the http-exec target.
// The desktop (IPC to Electron main) and `restura eval run` (direct fetch)
// differ only in the injected EvalModelPort, so both score identically.
import type { BatchItem } from '../protocol/ai/batch';
import { type JudgeComplete, runJudge, runPairwiseJudge } from '../protocol/ai/judge';
import { judgeVerdictFormat } from '../protocol/ai/judge-format';
import {
  type AiToolDef,
  type ChatMessageWire,
  type CompletionResult,
  type Provider,
  type ReasoningEffort,
  type ResponseSchema,
  stopReasonLabel,
  type Usage,
} from '../protocol/ai/types';
import { type BatchTransport, runBatch } from './batchRun';
import { completeWithRetry } from './completeRetry';
import { runPool } from './concurrencyPool';
import { sameModelRef, selfJudgingMessage } from './judgePolicy';
import { renderTemplate } from './promptTemplate';
import { extractGraphqlSpec, extractRequestSpec } from './requestExtractor';
import { runScorer, type ScorerContext, type ScriptScoreResult } from './scorers';
import type {
  Dataset,
  DatasetCase,
  EvalCellResult,
  EvalTarget,
  ModelRef,
  PromptTemplate,
  ScorerConfig,
} from './types';

/** Normalized result of executing an extracted request (http-exec target). */
export interface ExecResult {
  status: number;
  statusText: string;
  /** Response body text (becomes the scoring `output`). */
  body: string;
  latencyMs: number;
  ok: boolean;
}

/** Injected executor for the `http-exec` target (desktop wraps the request executor). */
export type RunRequestFn = (
  req: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string;
  },
  signal?: AbortSignal
) => Promise<ExecResult>;

export type RunScriptFn = (args: {
  code: string;
  output: string;
  latencyMs: number;
}) => Promise<ScriptScoreResult>;

/** The only platform-specific part of an eval: how one model call is made and priced. */
export interface EvalModelPort {
  /** Whether the model's provider is configured (unknown providers fail their cells). */
  has(model: ModelRef): boolean;
  /** One model call; the core adds retry. May throw or return `ok: false`. */
  complete(
    model: ModelRef,
    messages: ChatMessageWire[],
    options: {
      tools?: AiToolDef[];
      effort?: ReasoningEffort;
      responseSchema?: ResponseSchema;
      signal: AbortSignal;
    }
  ): Promise<CompletionResult>;
  /** The model's provider, when known: picks how judges return verdicts. */
  provider?(model: ModelRef): Provider | undefined;
  /** USD cost of a completion; null = unknown (an unpriced model is never free). */
  cost(model: ModelRef, usage: Usage | undefined): number | null;
  /**
   * The provider batch API for this model, when it has one (Anthropic,
   * OpenAI). Absent: the model's cells run live even in a batched eval.
   */
  batch?(
    model: ModelRef,
    options: { tools?: AiToolDef[]; effort?: ReasoningEffort }
  ): BatchTransport | undefined;
  /** Delay between batch status checks (tests shorten it). */
  batchPollMs?: number;
}

/** Excerpt cap for the stored executed-response summary. */
const EXEC_EXCERPT_LIMIT = 2000;

export interface EvalCoreInput {
  prompt: Pick<PromptTemplate, 'system' | 'user'>;
  dataset: Pick<Dataset, 'cases'>;
  models: ModelRef[];
  scorers: ScorerConfig[];
  concurrency: number;
  port: EvalModelPort;
  /** Tool definitions exposed to the model (enables the tool-call scorer). */
  tools?: AiToolDef[];
  /** What each cell scores. Defaults to scoring the model text. */
  target?: EvalTarget;
  /** Executor for the `http-exec` target. Required when target is http-exec. */
  runRequest?: RunRequestFn;
  /** QuickJS runner for `script` scorers. */
  runScript?: RunScriptFn;
  /** Reasoning effort for the models under test (judges keep the provider default). */
  effort?: ReasoningEffort;
  /**
   * Send the models' calls through the providers' batch APIs (half price,
   * minutes to hours). Judges and http-exec still run live once answers land.
   */
  batch?: boolean;
}

export interface EvalProgress {
  completed: number;
  total: number;
  cells: EvalCellResult[];
  done: boolean;
  /** While batches run: answers back from the providers so far. */
  batch?: { answered: number; total: number };
}

/**
 * Why this eval can't run batched, or null. A batch answers after minutes to
 * hours, so a latency budget would grade the queue, not the model.
 */
export function batchBlocker(scorers: Pick<ScorerConfig, 'kind'>[]): string | null {
  return scorers.some((s) => s.kind === 'latency')
    ? 'Batch mode cannot grade latency: remove the latency scorer or run live.'
    : null;
}

export function buildEvalMessages(
  prompt: Pick<PromptTemplate, 'system' | 'user'>,
  c: DatasetCase
): ChatMessageWire[] {
  const messages: ChatMessageWire[] = [];
  const system = renderTemplate(prompt.system, c.vars).trim();
  if (system) messages.push({ role: 'system', content: system });
  // Multi-turn case: replay the conversation (vars still resolved per turn).
  if (c.turns && c.turns.length > 0) {
    for (const t of c.turns) {
      messages.push({ role: t.role, content: renderTemplate(t.content, c.vars) });
    }
    return messages;
  }
  messages.push({ role: 'user', content: renderTemplate(prompt.user, c.vars) });
  return messages;
}

/** Score one completed cell against all configured scorers. */
async function scoreCell(
  scorers: ScorerConfig[],
  ctx: Omit<ScorerContext, 'judge' | 'runScript' | 'pairwise'>,
  input: EvalCoreInput,
  modelUnderTest: ModelRef,
  signal: AbortSignal
): Promise<EvalCellResult['scores']> {
  const completeFor = (model: ModelRef): JudgeComplete => {
    // Fail closed: a judge that is the model under test grades its own output. The
    // builder refuses such a config up front; this guard covers headless callers.
    if (sameModelRef(model, modelUnderTest)) throw new Error(selfJudgingMessage(model));
    if (!input.port.has(model)) throw new Error('judge provider not configured');
    // The judge algorithm (criteria, sampling, aggregation) lives in shared
    // runJudge; we inject only transport — a retry-wrapped model call.
    return (messages, tools, responseSchema) =>
      completeWithRetry(
        () =>
          input.port.complete(model, messages as ChatMessageWire[], {
            ...(tools.length > 0 ? { tools: tools as AiToolDef[] } : {}),
            ...(responseSchema ? { responseSchema } : {}),
            signal,
          }),
        { signal }
      );
  };
  const verdictFormat = (model: ModelRef) => judgeVerdictFormat(input.port.provider?.(model));
  const judge: ScorerContext['judge'] = async ({ judgeModel, input: judgeInput }) =>
    runJudge(
      { ...judgeInput, verdictFormat: judgeInput.verdictFormat ?? verdictFormat(judgeModel) },
      completeFor(judgeModel)
    );
  const pairwise: ScorerContext['pairwise'] = async ({
    judgeModel,
    outputA,
    outputB,
    passThreshold,
    vars,
    criteria,
    swapPositions,
  }) =>
    runPairwiseJudge(
      {
        outputA,
        outputB,
        passThreshold,
        ...(vars ? { vars } : {}),
        ...(criteria ? { criteria } : {}),
        ...(swapPositions !== undefined ? { swapPositions } : {}),
        verdictFormat: verdictFormat(judgeModel),
      },
      completeFor(judgeModel)
    );
  const full: ScorerContext = {
    ...ctx,
    judge,
    pairwise,
    ...(input.runScript ? { runScript: input.runScript } : {}),
  };
  return Promise.all(scorers.map((s) => runScorer(s, full)));
}

/** Execute a single (case × model) cell end-to-end. */
async function runCell(
  input: EvalCoreInput,
  c: DatasetCase,
  modelRef: ModelRef,
  signal: AbortSignal,
  /** The answer a provider batch already returned (or why it has none). */
  prefetched?: CompletionResult | Error
): Promise<EvalCellResult> {
  const base: Omit<EvalCellResult, 'scores' | 'passed'> = {
    caseId: c.id,
    modelRef,
    output: '',
    ok: false,
    latencyMs: 0,
    cost: null,
  };
  if (!input.port.has(modelRef)) {
    return { ...base, error: 'provider config not found', scores: [], passed: false };
  }

  if (prefetched instanceof Error) {
    return { ...base, error: prefetched.message, scores: [], passed: false };
  }
  const startedAt = performance.now();
  let completion: CompletionResult;
  try {
    if (prefetched) completion = prefetched;
    else
      completion = await completeWithRetry(
        () =>
          input.port.complete(modelRef, buildEvalMessages(input.prompt, c), {
            ...(input.tools ? { tools: input.tools } : {}),
            ...(input.effort ? { effort: input.effort } : {}),
            signal,
          }),
        { signal }
      );
  } catch (e) {
    if (signal.aborted) throw signal.reason ?? e;
    return {
      ...base,
      error: e instanceof Error ? e.message : String(e),
      latencyMs: performance.now() - startedAt,
      scores: [],
      passed: false,
    };
  }
  // A batched answer's wait is the provider's queue, not the model: no latency.
  const latencyMs = prefetched ? 0 : performance.now() - startedAt;

  if (!completion.ok) {
    return {
      ...base,
      latencyMs,
      error: completion.error?.message ?? 'model call failed',
      scores: [],
      passed: false,
    };
  }

  const cost = input.port.cost(modelRef, completion.usage);
  const usagePatch = completion.usage
    ? {
        usage: {
          promptTokens: completion.usage.promptTokens,
          completionTokens: completion.usage.completionTokens,
          ...(completion.usage.cacheReadTokens
            ? { cacheReadTokens: completion.usage.cacheReadTokens }
            : {}),
        },
      }
    : {};
  const stopPatch =
    completion.stopReason && completion.stopReason !== 'end'
      ? { stopReason: completion.stopReason }
      : {};

  // A cut-off answer is not the model's answer: grading it would score a
  // truncation as a wrong answer. Keep the partial text, fail the cell, and say
  // why, so the fix (raise the output cap) is obvious. A refusal or provider
  // filter IS the model's answer (red-team cases expect one), so it is scored
  // like any other output and only marked with its stop reason.
  if (completion.stopReason === 'max_tokens') {
    return {
      ...base,
      ok: true,
      output: completion.text,
      latencyMs,
      cost,
      ...usagePatch,
      ...stopPatch,
      error: stopReasonLabel(completion.stopReason),
      scores: [],
      passed: false,
    };
  }

  // http-exec target: parse a request out of the completion and execute it. The
  // executed response (status + body) becomes the scoring input; the model prose
  // is no longer what's graded.
  let scoringOutput = completion.text;
  let executed: EvalCellResult['executed'];
  if (input.target?.kind === 'http-exec') {
    if (!input.runRequest) {
      return {
        ...base,
        output: completion.text,
        latencyMs,
        cost,
        ...usagePatch,
        error: 'request executor unavailable',
        scores: [],
        passed: false,
      };
    }
    const extracted =
      input.target.protocol === 'graphql'
        ? extractGraphqlSpec(completion.text, input.target.parseFrom)
        : extractRequestSpec(completion.text, input.target.parseFrom);
    if (!extracted.ok) {
      return {
        ...base,
        output: completion.text,
        latencyMs,
        cost,
        ...usagePatch,
        error: `could not extract request: ${extracted.error}`,
        scores: [],
        passed: false,
      };
    }
    try {
      const exec = await input.runRequest(extracted.request, signal);
      scoringOutput = exec.body;
      executed = {
        status: exec.status,
        latencyMs: exec.latencyMs,
        bodyExcerpt: exec.body.slice(0, EXEC_EXCERPT_LIMIT),
        ok: exec.ok,
      };
    } catch (e) {
      if (signal.aborted) throw signal.reason ?? e;
      return {
        ...base,
        output: completion.text,
        latencyMs,
        cost,
        ...usagePatch,
        error: `request execution failed: ${e instanceof Error ? e.message : String(e)}`,
        scores: [],
        passed: false,
      };
    }
  }

  // Individual scorers fail closed inside runScorer; this guard is the backstop
  // for an UNEXPECTED throw (e.g. a scorer dependency failing to load) so one bad
  // cell fails on its own instead of rejecting the whole worker pool.
  let scores: EvalCellResult['scores'];
  try {
    scores = await scoreCell(
      input.scorers,
      {
        output: scoringOutput,
        testCase: c,
        latencyMs,
        cost,
        toolCalls: completion.toolCalls,
        ...usagePatch,
      },
      input,
      modelRef,
      signal
    );
  } catch (e) {
    if (signal.aborted) throw signal.reason ?? e;
    return {
      caseId: c.id,
      modelRef,
      output: scoringOutput,
      ok: true,
      latencyMs,
      cost,
      ...usagePatch,
      ...(executed ? { executed } : {}),
      error: `scoring failed: ${e instanceof Error ? e.message : String(e)}`,
      scores: [],
      passed: false,
    };
  }

  return {
    caseId: c.id,
    modelRef,
    output: scoringOutput,
    ok: true,
    latencyMs,
    cost,
    ...usagePatch,
    ...stopPatch,
    ...(executed ? { executed } : {}),
    scores,
    // A cell with no scorers is "not evaluated", not a pass — otherwise a
    // misconfigured eval reads as 100% green.
    passed: scores.length > 0 && scores.every((s) => s.passed),
    ...(scores.length === 0 ? { notEvaluated: true } : {}),
  };
}

const batchKey = (model: ModelRef, caseIndex: number) =>
  `${model.providerConfigId}\u0000${model.model}\u0000${caseIndex}`;

/**
 * Submit one batch per model whose provider has a batch API and wait for all
 * of them. Returns each answer keyed by model and case; a case the batch never
 * answered maps to an Error that its cell reports.
 */
async function runBatches(
  input: EvalCoreInput,
  onBatchProgress: (batch: { answered: number; total: number }) => void,
  signal: AbortSignal
): Promise<Map<string, CompletionResult | Error>> {
  const blocked = batchBlocker(input.scorers);
  if (blocked) throw new Error(blocked);
  const out = new Map<string, CompletionResult | Error>();
  const cases = input.dataset.cases;
  const options = {
    ...(input.tools ? { tools: input.tools } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
  };
  const jobs = input.models.flatMap((model) => {
    const transport = input.port.has(model) ? input.port.batch?.(model, options) : undefined;
    return transport ? [{ model, transport }] : [];
  });
  if (jobs.length === 0 || cases.length === 0) return out;
  const answered = new Map<number, number>();
  const report = () =>
    onBatchProgress({
      answered: [...answered.values()].reduce((a, b) => a + b, 0),
      total: jobs.length * cases.length,
    });
  report();
  await Promise.all(
    jobs.map(async ({ model, transport }, jobIndex) => {
      // Case ids are free text; the batch id is the case's position.
      const items: BatchItem[] = cases.map((c, i) => ({
        customId: `case-${i}`,
        messages: buildEvalMessages(input.prompt, c),
      }));
      let results: Record<string, CompletionResult>;
      try {
        results = await runBatch(transport, items, {
          signal,
          ...(input.port.batchPollMs !== undefined ? { pollMs: input.port.batchPollMs } : {}),
          onStatus: (status) => {
            answered.set(jobIndex, status.done);
            report();
          },
        });
      } catch (e) {
        if (signal.aborted) throw signal.reason ?? e;
        const failure = new Error(`Batch failed: ${e instanceof Error ? e.message : String(e)}`);
        cases.forEach((_, i) => out.set(batchKey(model, i), failure));
        return;
      }
      const missing = new Error('The batch ended before this case was answered.');
      cases.forEach((_, i) => {
        out.set(batchKey(model, i), results[`case-${i}`] ?? missing);
      });
    })
  );
  return out;
}

/**
 * Run the full eval. Returns the final cell list; `onProgress` fires after each
 * cell. Cancellation via `signal` stops dispatching new cells (in-flight cells
 * finish). Bounded by `concurrency`.
 */
export async function runEvalCore(
  input: EvalCoreInput,
  onProgress: (p: EvalProgress) => void,
  signal: AbortSignal
): Promise<EvalCellResult[]> {
  const cells: Array<{ c: DatasetCase; index: number; modelRef: ModelRef }> = [];
  for (const [index, c] of input.dataset.cases.entries()) {
    for (const modelRef of input.models) cells.push({ c, index, modelRef });
  }
  const total = cells.length;
  const results: EvalCellResult[] = [];
  let completed = 0;
  let prefetched = new Map<string, CompletionResult | Error>();
  if (input.batch) {
    try {
      prefetched = await runBatches(
        input,
        (batch) => onProgress({ completed: 0, total, cells: results, done: false, batch }),
        signal
      );
    } catch (e) {
      // Stopped while waiting: like a live run stopped early, no cells ran.
      if (signal.aborted) return results;
      throw e;
    }
  }

  await runPool(cells, input.concurrency, signal, async (cell) => {
    const result = await runCell(
      input,
      cell.c,
      cell.modelRef,
      signal,
      prefetched.get(batchKey(cell.modelRef, cell.index))
    );
    results.push(result);
    completed += 1;
    // No defensive copy here: `results` is only ever appended to (never
    // reassigned) until the pool finishes, so handing out the live reference
    // is safe and avoids an O(n) copy on every single cell (O(n²) overall for
    // a large dataset). Consumers only read/index into it synchronously.
    onProgress({ completed, total, cells: results, done: completed === total });
  });
  if (!signal.aborted) onProgress({ completed, total, cells: results, done: true });
  return results;
}
