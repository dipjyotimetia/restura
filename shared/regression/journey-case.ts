/**
 * Synthetic HTTP → Kafka → SSE journey cases (#1478, first increment).
 * Offline fixture evidence only: this module never reads the live stream
 * timeline, a broker or an SSE connection.
 */
import { z } from 'zod';
import { sha256Hex } from '../protocol/crypto-utils';

export const JOURNEY_SOURCE_KINDS = ['http', 'kafka', 'sse'] as const;
export type JourneySourceKind = (typeof JOURNEY_SOURCE_KINDS)[number];

const MAX_SOURCES = 8;
const MAX_OBSERVATIONS = 1_000;
/** Same identifier rule as HTTP regression cases. */
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
/** A synthetic correlation value: never a real request, order or customer ID. */
const correlation = z.string().regex(/^demo-[a-z0-9-]{1,59}$/);
const offset = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * Where the correlation value was selected from. v1 allows an HTTP header
 * name, or a dotted path of plain property names in a Kafka/SSE JSON payload.
 */
const selector = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('header'), name: z.string().regex(/^[a-z0-9-]{1,64}$/) }),
  z.strictObject({
    kind: z.literal('json'),
    path: z.string().regex(/^\$(?:\.[A-Za-z_][A-Za-z0-9_]{0,63}){1,8}$/),
  }),
]);
const observation = z.strictObject({
  offset,
  /** The selected value, or null when the selector matched nothing. */
  correlation: correlation.nullable(),
});
/** Why a window is not a complete capture. */
const gap = z.enum(['truncated', 'reconnected', 'dropped', 'timeout']);
const source = z
  .strictObject({
    id,
    kind: z.enum(JOURNEY_SOURCE_KINDS),
    selector,
    complete: z.boolean(),
    gap: gap.optional(),
    observations: z.array(observation).max(MAX_OBSERVATIONS),
  })
  .refine((value) => value.complete === (value.gap === undefined))
  .refine((value) => (value.kind === 'http') === (value.selector.kind === 'header'));
const journeyObservation = z.strictObject({
  correlation,
  sources: z.array(source).min(1).max(MAX_SOURCES),
});
const assertion = z.strictObject({
  sourceId: id,
  count: z.enum(['at-least-one', 'exactly-one']),
});
const caseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('journey'),
  caseId: id,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  observation: journeyObservation,
  observationDigest: z.string().regex(/^[0-9a-f]{64}$/),
  assertions: z
    .array(assertion)
    .min(1)
    .max(MAX_SOURCES * 2),
});

export type JourneyCase = z.infer<typeof caseSchema>;
export type JourneyObservation = z.infer<typeof journeyObservation>;
export type JourneyAssertion = z.infer<typeof assertion>;
export type JourneyGap = z.infer<typeof gap>;
export type JourneyCaseError =
  | 'invalid-case'
  | 'unsupported-schema'
  | 'duplicate-source'
  | 'duplicate-offset'
  | 'duplicate-assertion'
  | 'unknown-source';

export function parseJourneyCase(
  input: unknown
): { ok: true; value: JourneyCase } | { ok: false; reason: JourneyCaseError } {
  if (
    typeof input === 'object' &&
    input !== null &&
    'schemaVersion' in input &&
    typeof input.schemaVersion === 'number' &&
    input.schemaVersion !== 1
  ) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  const result = caseSchema.safeParse(input);
  if (!result.success) return { ok: false, reason: 'invalid-case' };
  const sources = new Set<string>();
  for (const item of result.data.observation.sources) {
    if (sources.has(item.id)) return { ok: false, reason: 'duplicate-source' };
    sources.add(item.id);
    // Offsets are the per-source order and its tie-breaker, so they must be unique.
    const offsets = new Set(item.observations.map((obs) => obs.offset));
    if (offsets.size !== item.observations.length) {
      return { ok: false, reason: 'duplicate-offset' };
    }
  }
  const checked = new Set<string>();
  for (const { sourceId, count } of result.data.assertions) {
    const key = JSON.stringify([sourceId, count]);
    if (checked.has(key)) return { ok: false, reason: 'duplicate-assertion' };
    checked.add(key);
    if (!sources.has(sourceId)) return { ok: false, reason: 'unknown-source' };
  }
  return { ok: true, value: result.data };
}

/**
 * Fixed key order. Sources keep their array order; observations are sorted by
 * offset, so a fixture's visual order does not change its identity or verdict.
 */
export function canonicalJourneyObservation(input: JourneyObservation): string {
  return JSON.stringify({
    correlation: input.correlation,
    sources: input.sources.map((item) => ({
      id: item.id,
      kind: item.kind,
      selector:
        item.selector.kind === 'header'
          ? { kind: 'header', name: item.selector.name }
          : { kind: 'json', path: item.selector.path },
      complete: item.complete,
      gap: item.gap ?? null,
      observations: [...item.observations]
        .sort((a, b) => a.offset - b.offset)
        .map((obs) => ({ offset: obs.offset, correlation: obs.correlation })),
    })),
  });
}

/** Fixed key order; assertion order is part of the evidence identity. */
export function canonicalJourneyAssertions(assertions: readonly JourneyAssertion[]): string {
  return JSON.stringify(assertions.map(({ sourceId, count }) => ({ sourceId, count })));
}

export function journeyObservationDigest(input: JourneyObservation): Promise<string> {
  return sha256Hex(canonicalJourneyObservation(input));
}

export function journeyAssertionsDigest(assertions: readonly JourneyAssertion[]): Promise<string> {
  return sha256Hex(canonicalJourneyAssertions(assertions));
}

export type JourneyAssertionResult = {
  index: number;
  sourceId: string;
  count: JourneyAssertion['count'];
} & (
  | { verdict: 'pass'; reason: 'matched' }
  | { verdict: 'assertion-failed'; reason: 'missing' | 'duplicate' }
  | { verdict: 'not-verified'; reason: JourneyGap | 'unresolved-correlation' }
);

/**
 * Evaluate each assertion against its own source only. Absence and exact
 * counts are judged only on a complete window where every observation's
 * correlation resolved; otherwise the assertion is not verified. Evidence
 * already present still counts: a match passes at-least-one, and two matches
 * fail exactly-one, in any window.
 */
export function evaluateJourneyCase(journey: JourneyCase): JourneyAssertionResult[] {
  const sources = new Map(journey.observation.sources.map((item) => [item.id, item]));
  return journey.assertions.map(({ sourceId, count }, index) => {
    const item = sources.get(sourceId);
    if (!item) throw new Error('assertion names an unknown source');
    const base = { index, sourceId, count };
    const matches = item.observations.filter(
      (obs) => obs.correlation === journey.observation.correlation
    ).length;
    const unknown: JourneyGap | 'unresolved-correlation' | undefined =
      item.gap ??
      (item.observations.some((obs) => obs.correlation === null)
        ? 'unresolved-correlation'
        : undefined);
    if (count === 'exactly-one' && matches > 1) {
      return { ...base, verdict: 'assertion-failed', reason: 'duplicate' };
    }
    if (matches >= 1 && (count === 'at-least-one' || !unknown)) {
      return { ...base, verdict: 'pass', reason: 'matched' };
    }
    if (unknown) return { ...base, verdict: 'not-verified', reason: unknown };
    return { ...base, verdict: 'assertion-failed', reason: 'missing' };
  });
}

/**
 * A definite failure is reported even when another assertion could not be
 * verified; the per-assertion results show which ones were not verified.
 */
export function journeyVerdict(
  results: readonly JourneyAssertionResult[]
): 'pass' | 'assertion-failed' | 'not-verified' {
  if (results.some((result) => result.verdict === 'assertion-failed')) return 'assertion-failed';
  if (results.some((result) => result.verdict === 'not-verified')) return 'not-verified';
  return 'pass';
}
