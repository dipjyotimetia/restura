import { describe, expect, it } from 'vitest';
import { applyStructuredChoices, createStructuredMerge } from './structured-merge';

describe('createStructuredMerge: keyed array edges', () => {
  it('keys elements by a numeric id and merges them per element', () => {
    const base = {
      rows: [
        { id: 1, v: 'a' },
        { id: 2, v: 'b' },
      ],
    };
    const local = {
      rows: [
        { id: 1, v: 'A' },
        { id: 2, v: 'b' },
      ],
    };
    const incoming = {
      rows: [
        { id: 1, v: 'a' },
        { id: 2, v: 'B' },
      ],
    };
    expect(createStructuredMerge(base, local, incoming)).toEqual({
      result: {
        rows: [
          { id: 1, v: 'A' },
          { id: 2, v: 'B' },
        ],
      },
      conflicts: [],
    });
  });

  it('does not key by a non-finite or non-scalar id, and falls back to name', () => {
    const base = { rows: [{ id: Number.NaN, name: 'x', v: 1 }] };
    const local = { rows: [{ id: Number.NaN, name: 'x', v: 2 }] };
    const incoming = { rows: [{ id: Number.NaN, name: 'x', v: 3 }] };
    const merge = createStructuredMerge(base, local, incoming);
    // Keyed by name: the conflict is on the element's field, not the whole array.
    expect(merge.conflicts.map((c) => c.path)).toEqual(['/rows/0/v']);
  });

  it('treats an array with a non-record element as atomic', () => {
    const merge = createStructuredMerge(
      { rows: [{ id: 'a' }] },
      { rows: [{ id: 'a' }, 1] },
      {
        rows: [{ id: 'a' }, 2],
      }
    );
    expect(merge.conflicts.map((c) => c.path)).toEqual(['/rows']);
  });

  it('drops an element one side deleted while the other left it unchanged', () => {
    const base = {
      rows: [
        { id: 'a', v: 1 },
        { id: 'b', v: 1 },
      ],
    };
    const local = {
      rows: [
        { id: 'a', v: 1 },
        { id: 'b', v: 2 },
      ],
    };
    const incoming = { rows: [{ id: 'b', v: 1 }] };
    expect(createStructuredMerge(base, local, incoming).result).toEqual({
      rows: [{ id: 'b', v: 2 }],
    });
  });

  it('does not merge records with a class prototype field by field', () => {
    class Box {
      readonly v: number;
      constructor(v: number) {
        this.v = v;
      }
    }
    const merge = createStructuredMerge({ x: new Box(1) }, { x: new Box(2) }, { x: new Box(3) });
    expect(merge.conflicts.map((c) => c.path)).toEqual(['/x']);
  });
});

describe('applyStructuredChoices: pointer edges', () => {
  it('recreates a missing parent when choosing a nested value', () => {
    const merge = {
      result: {},
      conflicts: [
        {
          path: '/a/b',
          base: { present: false as const },
          local: { present: false as const },
          incoming: { present: true as const, value: 5 },
        },
      ],
    };
    expect(applyStructuredChoices(merge, { '/a/b': 'incoming' })).toEqual({ a: { b: 5 } });
  });

  it('replaces a non-container root and ignores a non-index array segment', () => {
    const scalarRoot = {
      result: 'scalar',
      conflicts: [
        {
          path: '/k',
          base: { present: false as const },
          local: { present: true as const, value: 1 },
          incoming: { present: true as const, value: 2 },
        },
      ],
    };
    expect(applyStructuredChoices(scalarRoot, { '/k': 'local' })).toEqual({ k: 1 });
    const arrayRoot = {
      result: ['a'],
      conflicts: [
        {
          path: '/x',
          base: { present: false as const },
          local: { present: true as const, value: 1 },
          incoming: { present: true as const, value: 2 },
        },
      ],
    };
    expect(applyStructuredChoices(arrayRoot, { '/x': 'incoming' })).toEqual(['a']);
  });

  it('deleting a key the result does not hold is a no-op', () => {
    const merge = {
      result: { keep: 1 },
      conflicts: [
        {
          path: '/gone',
          base: { present: true as const, value: 1 },
          local: { present: false as const },
          incoming: { present: true as const, value: 2 },
        },
      ],
    };
    expect(applyStructuredChoices(merge, { '/gone': 'delete' })).toEqual({ keep: 1 });
  });
});
