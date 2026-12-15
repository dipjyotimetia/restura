import { describe, expect, it } from 'vitest';
import { canonicalJourneyObservation, evaluateJourney, parseJourney } from './journey-case';

const match = { offset: 0, correlation: 'demo-1' };
const good = { complete: true, observations: [match] };
const fixture = (events = good) => ({
  correlation: 'demo-1',
  windows: { http: good, kafka: events, sse: good },
});

describe('synthetic journey observation', () => {
  it('matches one observation per source', () => {
    expect(evaluateJourney(fixture())).toEqual({ status: 'passed' });
  });

  it('fails missing, wrongly correlated or duplicate events in a complete source', () => {
    for (const observations of [
      [],
      [{ ...match, correlation: 'demo-other' }],
      [match, { ...match, offset: 1 }],
    ]) {
      expect(evaluateJourney(fixture({ complete: true, observations }))).toEqual({
        status: 'failed',
        sources: ['kafka'],
      });
    }
  });

  it('does not infer missing or duplicate events from incomplete or unknown observations', () => {
    expect(evaluateJourney(fixture({ ...good, complete: false }))).toEqual({
      status: 'not_verified',
      sources: ['kafka'],
    });
    expect(
      evaluateJourney({
        ...fixture(),
        windows: {
          ...fixture().windows,
          kafka: { complete: true, observations: [{ offset: 0, correlation: null }] },
        },
      })
    ).toEqual({ status: 'not_verified', sources: ['kafka'] });
  });

  it('uses stable offsets, not input order, and rejects repeated offsets', () => {
    const other = { offset: 1, correlation: 'demo-other' };
    const a = parseJourney(fixture({ complete: true, observations: [other, match] }));
    const b = parseJourney(fixture({ complete: true, observations: [match, other] }));
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    if (!a || !b) throw new Error('expected valid synthetic observations');
    expect(canonicalJourneyObservation(a)).toBe(canonicalJourneyObservation(b));
    expect(evaluateJourney(a)).toEqual({ status: 'passed' });
    expect(
      evaluateJourney(
        fixture({
          complete: true,
          observations: [match, { ...other, offset: 0 }],
        })
      ).status
    ).toBe('not_verified');
  });
});
