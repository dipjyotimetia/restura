// Rough pre-run cost estimate for Evals and Arena, so a large run's price is
// visible before the user commits. Token counts are estimated from characters
// (about 4 per token) and an assumed reply length; real cost is reported per
// cell after the run.
import { buildEvalMessages } from '@shared/ai-lab/evalCore';
import { supportsBatch } from '@shared/protocol/ai/batch';
import { BATCH_PRICE_FACTOR } from '@shared/protocol/ai/batch-results';
import { getProviderModule } from '@shared/protocol/ai/providers';
import { findModelPrice } from '@shared/protocol/ai/providers/types';
import type { AiLabProviderConfig, DatasetCase, ModelRef, PromptTemplate } from '../types';

/** Assumed reply length per call when nothing better is known. */
export const ASSUMED_OUTPUT_TOKENS = 400;
/** A judge reads the prompt, the answer and its rubric, and writes a short verdict. */
const JUDGE_EXTRA_INPUT_TOKENS = 600;
const JUDGE_OUTPUT_TOKENS = 300;

export interface CostEstimate {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Sum over priced models; a lower bound when `unpricedModels` is non-empty. */
  usd: number;
  /** `provider:model` keys with no known price (never counted as free). */
  unpricedModels: string[];
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** USD per million tokens for a model, or null when the price is unknown. */
export function priceFor(
  cfg: AiLabProviderConfig | undefined,
  model: string
): { input: number; output: number } | null {
  if (!cfg) return null;
  if (cfg.costPolicy === 'local-zero' || cfg.provider === 'ollama') return { input: 0, output: 0 };
  const discovered = cfg.modelDetails?.[model]?.pricing;
  if (discovered?.promptPerMTokUSD !== undefined && discovered.completionPerMTokUSD !== undefined) {
    return { input: discovered.promptPerMTokUSD, output: discovered.completionPerMTokUSD };
  }
  try {
    const info = findModelPrice(getProviderModule(cfg.provider).models, model);
    return info ? { input: info.inputUSDPerMTok, output: info.outputUSDPerMTok } : null;
  } catch {
    return null;
  }
}

class Accumulator {
  calls = 0;
  inputTokens = 0;
  outputTokens = 0;
  usd = 0;
  private readonly unpriced = new Set<string>();

  private readonly providers: Record<string, AiLabProviderConfig>;

  constructor(providers: Record<string, AiLabProviderConfig>) {
    this.providers = providers;
  }

  add(ref: ModelRef, input: number, output: number, count = 1, factor = 1): void {
    this.calls += count;
    this.inputTokens += input * count;
    this.outputTokens += output * count;
    const price = priceFor(this.providers[ref.providerConfigId], ref.model);
    if (!price) this.unpriced.add(`${ref.providerConfigId}:${ref.model}`);
    else this.usd += ((input * price.input + output * price.output) * count * factor) / 1_000_000;
  }

  provider(ref: ModelRef): AiLabProviderConfig['provider'] | undefined {
    return this.providers[ref.providerConfigId]?.provider;
  }

  result(): CostEstimate {
    return {
      calls: this.calls,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      usd: this.usd,
      unpricedModels: [...this.unpriced],
    };
  }
}

function caseInputTokens(prompt: Pick<PromptTemplate, 'system' | 'user'>, c: DatasetCase): number {
  return buildEvalMessages(prompt, c).reduce(
    (sum, message) => sum + estimateTokens(message.content),
    0
  );
}

export function estimateEvalCost(args: {
  prompt: Pick<PromptTemplate, 'system' | 'user'>;
  cases: readonly DatasetCase[];
  models: readonly ModelRef[];
  judgeModels: readonly ModelRef[];
  providers: Record<string, AiLabProviderConfig>;
  outputTokens?: number;
  /** Batch mode: models with a batch API bill at the batch price; judges run live. */
  batch?: boolean;
}): CostEstimate {
  const output = args.outputTokens ?? ASSUMED_OUTPUT_TOKENS;
  const acc = new Accumulator(args.providers);
  const factorFor = (model: ModelRef) => {
    const provider = acc.provider(model);
    return args.batch && provider && supportsBatch(provider) ? BATCH_PRICE_FACTOR : 1;
  };
  for (const c of args.cases) {
    const input = caseInputTokens(args.prompt, c);
    for (const model of args.models) {
      acc.add(model, input, output, 1, factorFor(model));
      for (const judge of args.judgeModels) {
        acc.add(judge, input + output + JUDGE_EXTRA_INPUT_TOKENS, JUDGE_OUTPUT_TOKENS);
      }
    }
  }
  return acc.result();
}

export function estimateArenaCost(args: {
  system: string;
  cases: readonly DatasetCase[];
  models: readonly ModelRef[];
  judge: ModelRef | undefined;
  providers: Record<string, AiLabProviderConfig>;
}): CostEstimate {
  const acc = new Accumulator(args.providers);
  const pairs = (args.models.length * (args.models.length - 1)) / 2;
  for (const c of args.cases) {
    const input =
      estimateTokens(args.system) +
      estimateTokens(Object.values(c.vars).join('\n') || c.id) +
      (c.turns?.reduce((sum, turn) => sum + estimateTokens(turn.content), 0) ?? 0);
    for (const model of args.models) acc.add(model, input, ASSUMED_OUTPUT_TOKENS);
    // Pairwise judging runs both orders to cancel position bias.
    if (args.judge && pairs > 0) {
      acc.add(
        args.judge,
        input + 2 * ASSUMED_OUTPUT_TOKENS + JUDGE_EXTRA_INPUT_TOKENS,
        JUDGE_OUTPUT_TOKENS,
        pairs * 2
      );
    }
  }
  return acc.result();
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

/** One line for the UI, e.g. "≈ $0.42 for 120 calls (≈ 96K tokens, …)". */
export function formatCostEstimate(estimate: CostEstimate): string {
  const tokens = formatTokenCount(estimate.inputTokens + estimate.outputTokens);
  const unpricedCount = estimate.unpricedModels.length;
  const amount = estimate.usd < 0.01 ? estimate.usd.toFixed(4) : estimate.usd.toFixed(2);
  const usd =
    estimate.usd === 0 && unpricedCount === 0
      ? '$0'
      : `${unpricedCount > 0 ? '≥' : '≈'} $${amount}`;
  const unpriced =
    unpricedCount === 0
      ? ''
      : `; no price for ${unpricedCount === 1 ? '1 model' : `${unpricedCount} models`}`;
  return `${usd} for ${estimate.calls.toLocaleString()} calls (≈ ${tokens} tokens, assuming ~${ASSUMED_OUTPUT_TOKENS}-token replies${unpriced})`;
}
