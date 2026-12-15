import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  canonicalHttpAssertions,
  canonicalHttpObservation,
  evaluateHttpRegressionCase,
  httpAssertionsDigest,
  httpObservationDigest,
  parseHttpRegressionCase,
} from './http-case';

const input = {
  schemaVersion: 1,
  caseId: 'read-order',
  revision: 1,
  collectionId: 'collection',
  requestId: 'request',
  observation: {
    selections: [
      { id: 'header', kind: 'header', value: 'synthetic' },
      { id: 'state', kind: 'json', value: null },
      { id: 'status', kind: 'status', value: 200 },
    ],
  },
  observationDigest: '0'.repeat(64),
  assertions: [
    { selectionId: 'status', equals: 200 },
    { selectionId: 'header', equals: 'synthetic' },
    { selectionId: 'state', equals: false },
  ],
};

describe('saved HTTP regression case', () => {
  it('compares exact scalar values in assertion order', () => {
    const parsed = parseHttpRegressionCase(input);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(evaluateHttpRegressionCase(parsed.value)).toEqual([
      { index: 0, verdict: 'pass', reason: 'exact-match' },
      { index: 1, verdict: 'pass', reason: 'exact-match' },
      { index: 2, verdict: 'assertion-failed', reason: 'value-mismatch' },
    ]);
  });

  it.each([Number.MAX_SAFE_INTEGER + 1, 0.5, -0])(
    'rejects unsupported numbers (%s) at the shared boundary',
    (value) => {
      expect(
        parseHttpRegressionCase({
          ...input,
          observation: { selections: [{ id: 'state', kind: 'json', value }] },
          assertions: [{ selectionId: 'state', equals: 'literal' }],
        })
      ).toEqual({ ok: false, reason: 'invalid-case' });
    }
  );

  it('preserves distinct large values when they are supplied as strings', () => {
    const parsed = parseHttpRegressionCase({
      ...input,
      observation: { selections: [{ id: 'state', kind: 'json', value: '9007199254740992' }] },
      assertions: [{ selectionId: 'state', equals: '9007199254740993' }],
    });
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(evaluateHttpRegressionCase(parsed.value)[0]?.verdict).toBe('assertion-failed');
  });

  it('canonicalises key order without sorting selected fields', () => {
    expect(
      canonicalHttpObservation({
        selections: [
          { value: 200, id: 'status', kind: 'status' },
          { kind: 'json', value: null, id: 'state' },
        ],
      })
    ).toBe(
      '{"selections":[{"id":"status","kind":"status","value":200},{"id":"state","kind":"json","value":null}]}'
    );
  });

  it('canonicalises assertions in their saved order with a fixed key order', () => {
    expect(
      canonicalHttpAssertions([
        { equals: 'b', selectionId: 'second' },
        { selectionId: 'first', equals: 1 },
      ])
    ).toBe('[{"selectionId":"second","equals":"b"},{"selectionId":"first","equals":1}]');
  });

  it('digests the UTF-8 canonical text as lowercase SHA-256 hex on every platform', async () => {
    const observation = {
      selections: [{ id: 'name', kind: 'json' as const, value: 'caf\u00e9 \u2713' }],
    };
    const expected = createHash('sha256')
      .update(canonicalHttpObservation(observation), 'utf8')
      .digest('hex');
    expect(await httpObservationDigest(observation)).toBe(expected);
    expect(await httpAssertionsDigest(input.assertions)).toBe(
      createHash('sha256').update(canonicalHttpAssertions(input.assertions), 'utf8').digest('hex')
    );
  });

  it.each([
    [{ schemaVersion: 2 }, 'unsupported-schema'],
    [{ schemaVersion: '1' }, 'invalid-case'],
    [{ revision: 0 }, 'invalid-case'],
    [{ revision: 1.5 }, 'invalid-case'],
    [{ assertions: [] }, 'invalid-case'],
    [{ rawBody: 'secret-canary' }, 'invalid-case'],
    [{ observation: { selections: [{ id: 'status', kind: 'status', value: 0 }] } }, 'invalid-case'],
    [
      {
        observation: {
          selections: [...input.observation.selections, input.observation.selections[0]],
        },
      },
      'duplicate-selection',
    ],
    [{ assertions: [...input.assertions, input.assertions[0]] }, 'duplicate-assertion'],
    [{ assertions: [{ selectionId: 'missing', equals: 1 }] }, 'unknown-selection'],
    [{ assertions: [{ selectionId: 'status', equals: '200' }] }, 'invalid-expected-value'],
  ])('rejects invalid evidence with %j as %s', (changes, reason) => {
    expect(parseHttpRegressionCase({ ...input, ...changes })).toEqual({ ok: false, reason });
  });
});
