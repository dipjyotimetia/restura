import { describe, expect, it } from 'vitest';
import { caseSummary, draftFromDataset, normalizeCase, parseCases } from '../datasetDraft';

const turns = [{ role: 'user' as const, content: 'hi' }];

describe('datasetDraft', () => {
  it('keeps the fields a case may have and drops the wrong types', () => {
    const { _key, ...full } = normalizeCase({
      vars: { q: '1' },
      expected: 'e',
      reference: 'r',
      turns,
      split: 'test',
    });
    expect(_key).not.toBe('');
    expect(full).toEqual({ vars: { q: '1' }, expected: 'e', reference: 'r', turns, split: 'test' });
    expect(normalizeCase({ split: 'train' }).split).toBe('train');
    for (const bad of [null, { vars: [1] }, { vars: 'x', expected: 1, split: 'other' }]) {
      expect(normalizeCase(bad)).toEqual({ _key: expect.any(String), vars: {} });
    }
  });

  it('says why text is not a list of cases', () => {
    expect(parseCases('{}')).toEqual({ ok: false, error: 'the cases must be an array' });
    expect(parseCases('[')).toMatchObject({ ok: false, error: expect.stringMatching(/JSON/) });
    expect(parseCases('[{"vars":{"q":"1"}}]')).toMatchObject({
      ok: true,
      cases: [{ vars: { q: '1' } }],
    });
  });

  it('writes the JSON text only for the JSON tab', () => {
    const dataset = { id: 'd', name: 'D', cases: [{ id: 'a', vars: { q: '1' } }] } as never;
    expect(draftFromDataset(dataset, 'structured').jsonText).toBe('[]');
    expect(JSON.parse(draftFromDataset(dataset, 'json').jsonText)).toEqual([{ vars: { q: '1' } }]);
  });

  it('sums a case up in one line', () => {
    expect(caseSummary({ _key: 'a', vars: {} })).toBe('no variables');
    expect(
      caseSummary({
        _key: 'a',
        vars: { q: '1' },
        expected: 'e',
        reference: 'r',
        turns,
        split: 'test',
      })
    ).toBe('q=1, expected value, reference, 1 turn, test');
  });
});
