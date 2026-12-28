// Value imports from the schema module, not the `@shared/agent-lab` barrel:
// this file is in the web entry (store validators) and the barrel would pull
// the desktop-only agent runner with it.
import type { AgentSuite, AgentSuiteReport } from '@shared/agent-lab';
import { AgentSuiteSchema, ContentBlockSchema, TraceEventSchema } from '@shared/agent-lab/schema';
import { evalPassOutcome } from '@shared/ai-lab/evalPassThreshold';
import { z } from 'zod';
import type { ArenaRun, EvalRun } from '../types';
import type { RunStatus } from './types';

interface ReportBase {
  id: string;
  name: string;
  startedAt: number;
  finishedAt: number;
  status: RunStatus;
  /** Why the status is what it is when not self-evident (e.g. "nothing scored"). */
  statusReason?: string;
}

export type AiLabReportEnvelope =
  | (ReportBase & {
      kind: 'eval';
      payload: EvalRun;
    })
  | (ReportBase & {
      kind: 'agent-suite';
      payload: AgentSuiteReport;
      /** Immutable task/input/reference snapshot used to interpret the report. */
      suite: AgentSuite;
    })
  | (ReportBase & {
      kind: 'arena';
      payload: ArenaRun;
    });

const ReportBaseSchema = z.object({
  id: z.string(),
  name: z.string(),
  startedAt: z.number(),
  finishedAt: z.number(),
  status: z.enum(['queued', 'running', 'cancelling', 'passed', 'failed', 'error', 'cancelled']),
  statusReason: z.string().optional(),
});

const UsageSchema = z.object({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
});
const GraderScoreSchema = z.object({
  graderId: z.string(),
  kind: z.enum([
    'exact',
    'contains',
    'regex',
    'json-schema',
    'tool',
    'trajectory',
    'latency',
    'cost',
    'judge',
  ]),
  passed: z.boolean(),
  score: z.number().optional(),
  detail: z.string().optional(),
  judgeVotes: z
    .array(
      z.object({
        providerId: z.string(),
        model: z.string(),
        label: z.string(),
        score: z.number(),
        reasoning: z.string().optional(),
      })
    )
    .optional(),
  judgeFailures: z
    .array(z.object({ providerId: z.string(), model: z.string(), error: z.string() }))
    .optional(),
  minimumQuorum: z.number().int().nonnegative().optional(),
  usage: UsageSchema.optional(),
  costUSD: z.number().nonnegative().optional(),
  resourceCalls: z
    .object({
      attempted: z.number().int().nonnegative(),
      usageKnown: z.number().int().nonnegative(),
      costKnown: z.number().int().nonnegative(),
    })
    .optional(),
});
const ReliabilitySchema = z.object({
  agentId: z.string(),
  taskId: z.string(),
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  passRate: z.number(),
  confidence95: z.object({ low: z.number(), high: z.number() }),
  passAtK: z.record(z.string(), z.number()),
  passToK: z.record(z.string(), z.number()),
});
const ModelCapabilitiesSchema = z.object({
  inputModalities: z.array(z.enum(['text', 'image', 'audio', 'document'])),
  outputModalities: z.array(z.enum(['text', 'image', 'audio', 'document'])),
  structuredOutput: z.boolean(),
  toolCalling: z.boolean(),
  parallelToolCalls: z.boolean(),
  reasoning: z.boolean(),
  continuation: z.boolean(),
  serverTools: z.array(z.string()),
  maxContextTokens: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
});
const CapabilityProvenanceSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('user-override') }),
  z.object({
    source: z.literal('discovered'),
    adapterId: z.literal('openrouter.models'),
    adapterVersion: z.literal(1),
  }),
  z.object({
    source: z.literal('conservative-default'),
    reason: z.enum(['model-not-in-provider-catalog', 'no-trusted-capability-data']),
  }),
]);
export const AgentSuiteReportSchema = z.object({
  suiteId: z.string(),
  status: z.enum(['passed', 'failed', 'error', 'cancelled']),
  results: z.array(
    z.object({
      taskId: z.string(),
      agentId: z.string(),
      trial: z.number().int().positive(),
      status: z.enum(['passed', 'failed', 'error', 'cancelled']),
      output: z.array(ContentBlockSchema),
      trace: z.object({
        id: z.string(),
        suiteId: z.string(),
        taskId: z.string(),
        trial: z.number(),
        agentId: z.string(),
        startedAt: z.number(),
        finishedAt: z.number().optional(),
        events: z.array(TraceEventSchema),
      }),
      scores: z.array(GraderScoreSchema),
      error: z.string().optional(),
    })
  ),
  summary: z.object({
    total: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
    passRate: z.number(),
    confidence95: z.object({ low: z.number(), high: z.number() }),
    passAtK: z.record(z.string(), z.number()),
    passToK: z.record(z.string(), z.number()),
    reliabilityByCase: z.array(ReliabilitySchema),
  }),
  execution: z
    .object({
      modelCapabilities: z.array(
        z.object({
          providerId: z.string(),
          model: z.string(),
          capabilities: ModelCapabilitiesSchema,
          assertedByUser: z.boolean(),
          provenance: CapabilityProvenanceSchema,
        })
      ),
    })
    .optional(),
});

const EvalScoreSchema = z.object({
  scorerId: z.string(),
  kind: z.enum([
    'exact-match',
    'contains',
    'regex',
    'json-valid',
    'json-schema',
    'latency',
    'cost',
    'script',
    'judge',
    'tool-call',
    'pairwise',
  ]),
  passed: z.boolean(),
  score: z.number().optional(),
  detail: z.string().optional(),
  perCriterion: z
    .array(
      z.object({ name: z.string(), score: z.number(), pass: z.boolean(), reasoning: z.string() })
    )
    .optional(),
  variance: z.number().optional(),
});
export const EvalRunReportSchema = z.object({
  id: z.string(),
  evalConfigId: z.string(),
  configName: z.string(),
  datasetId: z.string().optional(),
  datasetName: z.string().optional(),
  modelLabels: z.record(z.string(), z.string()).optional(),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  status: z.enum(['running', 'done', 'cancelled', 'error']),
  interrupted: z.boolean().optional(),
  passThreshold: z.number().min(0).max(1).optional(),
  totalCells: z.number().int().nonnegative(),
  cells: z.array(
    z.object({
      caseId: z.string(),
      modelRef: z.object({ providerConfigId: z.string(), model: z.string() }),
      output: z.string(),
      ok: z.boolean(),
      error: z.string().optional(),
      latencyMs: z.number(),
      usage: z.object({ promptTokens: z.number(), completionTokens: z.number() }).optional(),
      cost: z.number().nullable(),
      scores: z.array(EvalScoreSchema),
      passed: z.boolean(),
      notEvaluated: z.boolean().optional(),
      executed: z
        .object({
          status: z.number(),
          latencyMs: z.number(),
          bodyExcerpt: z.string(),
          ok: z.boolean(),
        })
        .optional(),
    })
  ),
});

const ArenaMatchSchema = z.object({
  a: z.string(),
  b: z.string(),
  winner: z.enum(['a', 'b', 'tie', 'error']),
  error: z.string().optional(),
});

export const ArenaRunReportSchema = z.object({
  id: z.string(),
  datasetId: z.string(),
  datasetName: z.string(),
  modelKeys: z.array(z.string()),
  modelLabels: z.record(z.string(), z.string()),
  matches: z.array(ArenaMatchSchema),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  status: z.enum(['running', 'done', 'cancelled', 'error', 'partial']),
  interrupted: z.boolean().optional(),
});

export const AiLabReportEnvelopeSchema = z.discriminatedUnion('kind', [
  ReportBaseSchema.extend({ kind: z.literal('eval'), payload: EvalRunReportSchema }),
  ReportBaseSchema.extend({
    kind: z.literal('agent-suite'),
    payload: AgentSuiteReportSchema,
    suite: AgentSuiteSchema,
  }),
  ReportBaseSchema.extend({
    kind: z.literal('arena'),
    payload: ArenaRunReportSchema,
  }),
]) as unknown as z.ZodType<AiLabReportEnvelope>;

/**
 * Wraps the live run as-is, for display. Anything that leaves memory (saved
 * report, pending fallback) must go through `sanitizeEvalReportForPersistence`,
 * which compacts and redacts. Compaction cannot live here: this module is in
 * the store-validators import graph, and importing the eval-run store would
 * create a cycle.
 */
export function adaptEvalRunReport(run: EvalRun): AiLabReportEnvelope {
  const { status, reason } = evalStatus(run);
  return {
    id: run.id,
    kind: 'eval',
    name: run.configName,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? run.startedAt,
    status,
    ...(reason ? { statusReason: reason } : {}),
    payload: run,
  };
}

export function createAgentSuiteReportEnvelope(
  suite: AgentSuite,
  report: AgentSuiteReport,
  timing: { id: string; startedAt: number; finishedAt: number }
): AiLabReportEnvelope {
  return {
    ...timing,
    kind: 'agent-suite',
    name: suite.name,
    status: report.status,
    payload: report,
    suite: structuredClone(suite),
  };
}

/**
 * Arena runs share the report pipeline: `partial` (some matches errored and
 * were left out of the ratings) maps to `failed` with a reason, so the Reports
 * tab never shows a leaderboard built on failed calls as a clean pass.
 */
export function adaptArenaRunReport(run: ArenaRun): AiLabReportEnvelope {
  const base = {
    id: run.id,
    kind: 'arena' as const,
    name: `Arena: ${run.datasetName}`,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? run.startedAt,
    payload: run,
  };
  const errored = run.matches.filter((m) => m.winner === 'error').length;
  switch (run.status) {
    case 'running':
      return { ...base, status: 'running' };
    case 'done':
      return { ...base, status: 'passed' };
    case 'partial':
      return {
        ...base,
        status: 'failed',
        statusReason: `${errored} of ${run.matches.length} matches failed`,
      };
    case 'error':
      return { ...base, status: 'error', statusReason: 'every match failed' };
    case 'cancelled':
      return { ...base, status: 'cancelled' };
  }
}

/** Chip state for a report row: a run closed mid-flight reads `interrupted`, not `cancelled`. */
export function reportChipState(report: AiLabReportEnvelope): string {
  return report.kind !== 'agent-suite' && report.payload.interrupted
    ? 'interrupted'
    : report.status;
}

function evalStatus(run: EvalRun): { status: RunStatus; reason?: string } {
  if (run.status === 'running') return { status: 'running' };
  if (run.status !== 'done') return { status: run.status };
  // Runs recorded before the threshold existed keep their old 'passed' verdict;
  // re-judging history against a rule it never ran under would flip stored results.
  if (run.passThreshold === undefined) return { status: 'passed' };
  const { status, reason } = evalPassOutcome(run.cells, run.passThreshold);
  return reason ? { status, reason } : { status };
}
