// MCP tool-use bench: how well a model picks and fills an MCP server's tools.
//
// 1. One model call writes a realistic user request per tool, without naming
//    it (`generateToolUseProbes`). The user can edit the list.
// 2. Each probe goes to the model with every tool attached (`scoreToolUse`).
//    Nothing runs: the bench reads only the tool call the model asked for.
// 3. Scores: did it call the tool the probe was written for, do the arguments
//    match that tool's input schema, and which tools does it confuse.
//
// Platform neutral: callers supply the model through `ToolUseBenchModel`.
import { clampToolDescription, MAX_AGENT_TOOLS_PER_CALL } from '../agent-lab/tools';
import type { CompletionResult, ResponseSchema } from '../protocol/ai/types';
import { checkAgainstSchema } from '../protocol/mcp-output-schema';
import { runPool } from './concurrencyPool';

export interface BenchToolInput {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/** A tool as the model sees it: provider-safe name, clamped description. */
export interface BenchTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolUseBenchRequest {
  system: string;
  prompt: string;
  tools?: BenchTool[];
  responseSchema?: ResponseSchema;
}

export interface ToolUseBenchModel {
  complete(request: ToolUseBenchRequest, signal?: AbortSignal): Promise<CompletionResult>;
}

export interface ToolUseProbe {
  /** The MCP tool name the request was written for. */
  tool: string;
  request: string;
}

export type ToolUseOutcome = 'correct' | 'wrong-tool' | 'no-call' | 'error';

export interface ToolUseProbeResult extends ToolUseProbe {
  outcome: ToolUseOutcome;
  /** The MCP tool the model called first, if any. */
  chosen?: string;
  /** Schema check of the arguments against the chosen tool's input schema. */
  args?: 'valid' | 'invalid' | 'not-json' | 'unchecked';
  argsIssue?: string;
  /** Provider or transport error, or why the answer was not scored. */
  error?: string;
  /** How many tools the model called in its first answer. */
  callCount?: number;
}

export interface ToolUseBenchReport {
  results: ToolUseProbeResult[];
  summary: {
    probes: number;
    /** Probes with an answer (errors excluded). */
    scored: number;
    correct: number;
    wrongTool: number;
    noCall: number;
    errors: number;
    /** Calls whose arguments were checked against the chosen tool's schema. */
    argsChecked: number;
    argsValid: number;
    /** correct / scored, or null when nothing was scored. */
    accuracy: number | null;
    /** argsValid / argsChecked, or null. */
    argValidity: number | null;
    promptTokens: number;
    completionTokens: number;
    estimatedCostUSD: number;
    costUnknown: boolean;
  };
  perTool: Array<{ tool: string; probes: number; correct: number }>;
  /** Expected → chosen pairs for wrong-tool answers, most frequent first. */
  confusions: Array<{ expected: string; chosen: string; count: number }>;
}

export const MAX_PROBE_REQUEST_LENGTH = 2_000;
const PROVIDER_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Give each MCP tool a name every provider accepts (`[A-Za-z0-9_-]{1,64}`).
 * MCP allows dots and 128 characters; providers do not. Returns the provider
 * tools and the provider name → MCP name map.
 */
export function benchToolsFor(tools: BenchToolInput[]): {
  tools: BenchTool[];
  toMcp: Map<string, string>;
} {
  if (tools.length > MAX_AGENT_TOOLS_PER_CALL) {
    throw new Error(
      `The server lists ${tools.length} tools; one model call carries at most ${MAX_AGENT_TOOLS_PER_CALL}. Pick ${MAX_AGENT_TOOLS_PER_CALL} or fewer to bench.`
    );
  }
  const seenMcp = new Set<string>();
  const used = new Set<string>();
  const toMcp = new Map<string, string>();
  const out: BenchTool[] = [];
  tools.forEach((tool, index) => {
    if (seenMcp.has(tool.name)) {
      throw new Error(
        `The server lists the tool "${tool.name}" twice; a model cannot tell them apart.`
      );
    }
    seenMcp.add(tool.name);
    let name = PROVIDER_NAME.test(tool.name)
      ? tool.name
      : tool.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || `tool_${index}`;
    if (used.has(name)) name = `tool_${index}`;
    while (used.has(name)) name = `${name}_`.slice(-64);
    used.add(name);
    toMcp.set(name, tool.name);
    const schema =
      tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
        ? (tool.inputSchema as Record<string, unknown>)
        : { type: 'object', properties: {} };
    out.push({
      name,
      description: clampToolDescription(tool.description ?? ''),
      inputSchema: schema,
    });
  });
  return { tools: out, toMcp };
}

const PROBE_SCHEMA: ResponseSchema = {
  name: 'tool_use_probes',
  schema: {
    type: 'object',
    properties: {
      probes: {
        type: 'array',
        items: {
          type: 'object',
          properties: { tool: { type: 'string' }, request: { type: 'string' } },
          required: ['tool', 'request'],
          additionalProperties: false,
        },
      },
    },
    required: ['probes'],
    additionalProperties: false,
  },
};

function describeForProbes(tools: BenchTool[], toMcp: Map<string, string>): string {
  return tools
    .map((t) => {
      const props = t.inputSchema.properties;
      const params =
        props && typeof props === 'object' ? Object.keys(props).slice(0, 20).join(', ') : '';
      return `- ${toMcp.get(t.name) ?? t.name}: ${t.description.slice(0, 600) || '(no description)'}${params ? ` [parameters: ${params}]` : ''}`;
    })
    .join('\n');
}

/** Pull `{probes:[...]}` out of a reply, tolerating code fences and prose around it. */
export function parseProbes(
  text: string,
  known: ReadonlySet<string>,
  perTool: number
): ToolUseProbe[] {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The model did not return JSON probes.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('The model returned probes that are not valid JSON.');
  }
  const list =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { probes?: unknown }).probes)
      ? (parsed as { probes: unknown[] }).probes
      : null;
  if (!list) throw new Error('The model reply has no "probes" list.');
  const counts = new Map<string, number>();
  const out: ToolUseProbe[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const { tool, request } = item as { tool?: unknown; request?: unknown };
    if (typeof tool !== 'string' || typeof request !== 'string') continue;
    const text = request.trim();
    if (!known.has(tool) || !text) continue;
    const n = counts.get(tool) ?? 0;
    if (n >= perTool) continue;
    counts.set(tool, n + 1);
    out.push({ tool, request: text.slice(0, MAX_PROBE_REQUEST_LENGTH) });
  }
  if (out.length === 0) throw new Error('The model returned no usable probes for these tools.');
  return out;
}

/** One model call: a realistic request per tool (1-3 each) that never names it. */
export async function generateToolUseProbes(
  model: ToolUseBenchModel,
  tools: BenchToolInput[],
  options: { perTool?: number; signal?: AbortSignal } = {}
): Promise<ToolUseProbe[]> {
  if (tools.length === 0) throw new Error('The server lists no tools to bench.');
  const perTool = Math.min(3, Math.max(1, Math.trunc(options.perTool ?? 1)));
  const bench = benchToolsFor(tools);
  const res = await model.complete(
    {
      system:
        'You write test requests for a tool-selection benchmark. Each request is something a real user would type to an assistant that has these tools. Write it so exactly one listed tool is the right one to call. Never mention a tool by its name, and include any values the tool needs.',
      prompt: `Tools:\n${describeForProbes(bench.tools, bench.toMcp)}\n\nWrite ${perTool} request(s) per tool. Reply with JSON only: {"probes":[{"tool":"<tool name exactly as listed>","request":"<user request>"}]}`,
      responseSchema: PROBE_SCHEMA,
    },
    options.signal
  );
  if (!res.ok) throw new Error(res.error?.message ?? 'The probe-writing call failed.');
  if (res.stopReason === 'max_tokens') {
    throw new Error('The model ran out of output tokens while writing probes; bench fewer tools.');
  }
  return parseProbes(res.text, new Set(tools.map((t) => t.name)), perTool);
}

const SELECT_SYSTEM =
  "You are an assistant with tools. Handle the user's request by calling the one tool that fits it best, with the arguments it needs.";

async function scoreOne(
  model: ToolUseBenchModel,
  probe: ToolUseProbe,
  bench: { tools: BenchTool[]; toMcp: Map<string, string> },
  schemas: Map<string, unknown>,
  signal: AbortSignal | undefined
): Promise<{ result: ToolUseProbeResult; usage?: CompletionResult['usage']; answered?: true }> {
  let res: CompletionResult;
  try {
    res = await model.complete(
      { system: SELECT_SYSTEM, prompt: probe.request, tools: bench.tools },
      signal
    );
  } catch (err) {
    return {
      result: {
        ...probe,
        outcome: 'error',
        error: err instanceof Error ? err.message : String(err),
      },
    };
  }
  const usage = res.usage;
  const scored = (result: ToolUseProbeResult) => ({ result, usage, answered: true as const });
  if (!res.ok) {
    // A refused call bills nothing we can see: leave it out of the cost, like a thrown one.
    return {
      result: { ...probe, outcome: 'error', error: res.error?.message ?? 'Model call failed' },
      usage,
    };
  }
  // A reply cut off at the output limit drops its tool calls: not the model's choice.
  if (res.stopReason === 'max_tokens') {
    return scored({ ...probe, outcome: 'error', error: 'Stopped at the output token limit' });
  }
  const first = res.toolCalls[0];
  if (!first) return scored({ ...probe, outcome: 'no-call', callCount: 0 });
  const chosen = bench.toMcp.get(first.name) ?? first.name;
  const result: ToolUseProbeResult = {
    ...probe,
    outcome: chosen === probe.tool ? 'correct' : 'wrong-tool',
    chosen,
    callCount: res.toolCalls.length,
  };
  let args: unknown;
  try {
    args = first.input.trim() === '' ? {} : JSON.parse(first.input);
  } catch {
    return scored({ ...result, args: 'not-json' });
  }
  if (!schemas.has(chosen)) return scored({ ...result, args: 'unchecked' });
  const check = checkAgainstSchema(schemas.get(chosen), args);
  if (check.tooComplex) return scored({ ...result, args: 'unchecked' });
  const issue = check.issues[0];
  return scored(
    issue
      ? { ...result, args: 'invalid', argsIssue: `${issue.path}: ${issue.message}` }
      : { ...result, args: 'valid' }
  );
}

function ratio(n: number, d: number): number | null {
  return d === 0 ? null : n / d;
}

/** Send each probe to the model with every tool attached and score the first call. */
export async function scoreToolUse(
  model: ToolUseBenchModel,
  tools: BenchToolInput[],
  probes: ToolUseProbe[],
  options: {
    concurrency?: number;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  } = {}
): Promise<ToolUseBenchReport> {
  const bench = benchToolsFor(tools);
  const schemas = new Map(tools.map((t) => [t.name, t.inputSchema ?? {}]));
  const results: Array<ToolUseProbeResult | undefined> = new Array(probes.length);
  const usage = { promptTokens: 0, completionTokens: 0, estimatedCostUSD: 0, costUnknown: false };
  let done = 0;
  const signal = options.signal ?? new AbortController().signal;
  await runPool(probes, options.concurrency ?? 4, signal, async (probe, index) => {
    const scored = await scoreOne(model, probe, bench, schemas, options.signal);
    results[index] = scored.result;
    if (scored.usage) {
      usage.promptTokens += scored.usage.promptTokens;
      usage.completionTokens += scored.usage.completionTokens;
      usage.estimatedCostUSD += scored.usage.estimatedCostUSD;
      if (scored.usage.costUnknown) usage.costUnknown = true;
    } else if (scored.answered) {
      // The provider answered without saying what it used: the total is a floor.
      usage.costUnknown = true;
    }
    done += 1;
    options.onProgress?.(done, probes.length);
  });
  signal.throwIfAborted();
  return summarizeToolUse(
    results.map(
      (r, i) => r ?? { ...(probes[i] as ToolUseProbe), outcome: 'error', error: 'Not run' }
    ),
    usage
  );
}

/** Totals, per-tool accuracy and confusion pairs for a set of probe results. */
export function summarizeToolUse(
  results: ToolUseProbeResult[],
  usage: Pick<
    ToolUseBenchReport['summary'],
    'promptTokens' | 'completionTokens' | 'estimatedCostUSD' | 'costUnknown'
  >
): ToolUseBenchReport {
  const count = (o: ToolUseOutcome) => results.filter((r) => r.outcome === o).length;
  const correct = count('correct');
  const errors = count('error');
  const checked = results.filter(
    (r) => r.args === 'valid' || r.args === 'invalid' || r.args === 'not-json'
  );
  const argsValid = checked.filter((r) => r.args === 'valid').length;
  const perTool = new Map<string, { tool: string; probes: number; correct: number }>();
  const confusions = new Map<string, { expected: string; chosen: string; count: number }>();
  for (const r of results) {
    if (r.outcome === 'error') continue;
    const row = perTool.get(r.tool) ?? { tool: r.tool, probes: 0, correct: 0 };
    row.probes += 1;
    if (r.outcome === 'correct') row.correct += 1;
    perTool.set(r.tool, row);
    if (r.outcome === 'wrong-tool' && r.chosen) {
      const key = JSON.stringify([r.tool, r.chosen]);
      const c = confusions.get(key) ?? { expected: r.tool, chosen: r.chosen, count: 0 };
      c.count += 1;
      confusions.set(key, c);
    }
  }
  const scored = results.length - errors;
  return {
    results,
    summary: {
      probes: results.length,
      scored,
      correct,
      wrongTool: count('wrong-tool'),
      noCall: count('no-call'),
      errors,
      argsChecked: checked.length,
      argsValid,
      accuracy: ratio(correct, scored),
      argValidity: ratio(argsValid, checked.length),
      ...usage,
    },
    perTool: [...perTool.values()].sort(
      (a, b) => a.correct / a.probes - b.correct / b.probes || a.tool.localeCompare(b.tool)
    ),
    confusions: [...confusions.values()].sort(
      (a, b) => b.count - a.count || a.expected.localeCompare(b.expected)
    ),
  };
}
