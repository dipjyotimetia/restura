import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  canonicalJourneyObservation,
  evaluateJourneyCase,
  type JourneyCase,
  journeyObservationDigest,
  journeyVerdict,
  parseJourneyCase,
} from './journey-case';

type Obs = { offset: number; correlation: string | null };
const http = (observations: Obs[] = [{ offset: 0, correlation: 'demo-1' }]) => ({
  id: 'api',
  kind: 'http',
  selector: { kind: 'header', name: 'x-correlation-id' },
  complete: true,
  observations,
});
const kafka = (observations: Obs[], window: { complete?: boolean; gap?: string } = {}) => ({
  id: 'topic',
  kind: 'kafka',
  selector: { kind: 'json', path: '$.meta.correlationId' },
  complete: window.complete ?? true,
  ...(window.gap ? { gap: window.gap } : {}),
  observations,
});
const journey = (
  topic: ReturnType<typeof kafka>,
  count: 'exactly-one' | 'at-least-one' = 'exactly-one'
) => ({
  schemaVersion: 1,
  kind: 'journey',
  caseId: 'demo-case',
  revision: 1,
  observationDigest: '0'.repeat(64),
  observation: { correlation: 'demo-1', sources: [http(), topic] },
  assertions: [
    { sourceId: 'api', count: 'exactly-one' },
    { sourceId: 'topic', count },
  ],
});
function parsed(input: unknown): JourneyCase {
  const result = parseJourneyCase(input);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}
const topicResult = (input: unknown) => evaluateJourneyCase(parsed(input))[1];
const match = { offset: 5, correlation: 'demo-1' };

describe('synthetic journey case', () => {
  it('passes one matching observation per source', () => {
    const results = evaluateJourneyCase(parsed(journey(kafka([match]))));
    expect(results.map((r) => r.verdict)).toEqual(['pass', 'pass']);
    expect(journeyVerdict(results)).toBe('pass');
  });

  it.each([
    ['missing', [], 'missing'],
    ['wrong correlation', [{ ...match, correlation: 'demo-2' }], 'missing'],
    ['duplicate', [match, { ...match, offset: 6 }], 'duplicate'],
  ] as const)('fails %s in a complete source', (_name, observations, reason) => {
    expect(topicResult(journey(kafka([...observations])))).toMatchObject({
      verdict: 'assertion-failed',
      reason,
    });
  });

  it('does not infer absence or an exact count from a gap or an unresolved correlation', () => {
    expect(topicResult(journey(kafka([], { complete: false, gap: 'truncated' })))).toMatchObject({
      verdict: 'not-verified',
      reason: 'truncated',
    });
    expect(
      topicResult(journey(kafka([match], { complete: false, gap: 'reconnected' })))
    ).toMatchObject({ verdict: 'not-verified', reason: 'reconnected' });
    expect(topicResult(journey(kafka([match, { offset: 6, correlation: null }])))).toMatchObject({
      verdict: 'not-verified',
      reason: 'unresolved-correlation',
    });
  });

  it('still uses evidence that is present in an incomplete window', () => {
    const gap = { complete: false, gap: 'dropped' };
    expect(topicResult(journey(kafka([match], gap), 'at-least-one'))).toMatchObject({
      verdict: 'pass',
    });
    expect(topicResult(journey(kafka([match, { ...match, offset: 6 }], gap)))).toMatchObject({
      verdict: 'assertion-failed',
      reason: 'duplicate',
    });
  });

  it('reports a definite failure even when another assertion is not verified', () => {
    const input = journey(kafka([], { complete: false, gap: 'timeout' }));
    input.observation.sources[0] = http([]);
    const results = evaluateJourneyCase(parsed(input));
    expect(results.map((r) => r.verdict)).toEqual(['assertion-failed', 'not-verified']);
    expect(journeyVerdict(results)).toBe('assertion-failed');
  });

  it('orders by offset, not input order, for identity and verdict', () => {
    const other = { offset: 1, correlation: 'demo-2' };
    const a = parsed(journey(kafka([other, match])));
    const b = parsed(journey(kafka([match, other])));
    expect(canonicalJourneyObservation(a.observation)).toBe(
      canonicalJourneyObservation(b.observation)
    );
    expect(evaluateJourneyCase(a)).toEqual(evaluateJourneyCase(b));
  });

  it('digests the canonical UTF-8 observation with SHA-256', async () => {
    const { observation } = parsed(journey(kafka([match])));
    expect(await journeyObservationDigest(observation)).toBe(
      createHash('sha256').update(canonicalJourneyObservation(observation)).digest('hex')
    );
  });

  it.each([
    [
      'unsupported-schema',
      (j: ReturnType<typeof journey>) => Object.assign(j, { schemaVersion: 2 }),
    ],
    [
      'duplicate-offset',
      (j: ReturnType<typeof journey>) => {
        j.observation.sources[1] = kafka([match, { ...match, correlation: 'demo-2' }]);
      },
    ],
    [
      'duplicate-source',
      (j: ReturnType<typeof journey>) => {
        j.observation.sources.push(kafka([match]));
      },
    ],
    [
      'unknown-source',
      (j: ReturnType<typeof journey>) => {
        j.assertions.push({ sourceId: 'elsewhere', count: 'exactly-one' });
      },
    ],
    [
      'duplicate-assertion',
      (j: ReturnType<typeof journey>) => {
        j.assertions.push({ sourceId: 'topic', count: 'exactly-one' });
      },
    ],
    [
      'invalid-case',
      (j: ReturnType<typeof journey>) => {
        // An incomplete window must say why.
        j.observation.sources[1] = kafka([match], { complete: false });
      },
    ],
    [
      'invalid-case',
      (j: ReturnType<typeof journey>) => {
        // A Kafka or SSE correlation comes from a JSON path, not a header.
        j.observation.sources[1] = { ...kafka([match]), selector: { kind: 'header', name: 'x' } };
      },
    ],
    [
      'invalid-case',
      (j: ReturnType<typeof journey>) => {
        j.observation.sources[1] = { ...kafka([match]), selector: { kind: 'json', path: '$..a' } };
      },
    ],
    [
      'invalid-case',
      (j: ReturnType<typeof journey>) => {
        // Only synthetic correlation values.
        j.observation.correlation = 'customer-42';
      },
    ],
    [
      'invalid-case',
      (j: ReturnType<typeof journey>) => {
        j.assertions = [];
      },
    ],
  ])('refuses %s', (reason, edit) => {
    const input = journey(kafka([match]));
    edit(input);
    expect(parseJourneyCase(input)).toEqual({ ok: false, reason });
  });
});
