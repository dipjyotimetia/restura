import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { KeyValue, RequestBody } from '@/types';
import {
  type Keep,
  mergeAuth,
  mergeBody,
  mergeRows,
  mergeUrl,
  missingJsonFields,
  sameContent,
} from '../mergeValues';
import { rowsOf } from './helpers';

const row = (key: string, value: string, more: Partial<KeyValue> = {}): KeyValue => ({
  id: `${key}=${value}`,
  key,
  value,
  enabled: true,
  ...more,
});

function rows(base: KeyValue[], mine: KeyValue[], theirs: KeyValue[], ignoreCase = false) {
  const kept: string[] = [];
  const merged = mergeRows({
    base,
    mine,
    theirs,
    noun: 'row',
    keep: (field, spec) => kept.push(`${field}: ${spec}`),
    ignoreCase,
  });
  return { merged, kept };
}

describe('mergeRows', () => {
  it('keeps a switched-off row off and its id, and still takes a new value and description', () => {
    const { merged } = rows(
      [row('a', '1', { description: 'old' })],
      [row('a', '1', { id: 'mine', enabled: false, description: 'old' })],
      [row('a', '2', { description: 'new' })]
    );
    expect(merged).toEqual([
      { id: 'mine', key: 'a', value: '2', enabled: false, description: 'new' },
    ]);
  });

  it('drops an untouched row that the spec dropped, and a description it dropped', () => {
    const base = [row('a', '1'), row('b', '1', { description: 'old' })];
    expect(rows(base, base, [row('b', '1')]).merged).toEqual([row('b', '1')]);
  });

  it('leaves the rows in the order that the user gave them', () => {
    const mine = [row('own', '1'), row('q', '1'), row('own', '2')];
    expect(rows([row('q', '1')], mine, [row('q', '1')]).merged).toEqual(mine);
  });

  it('drops a row that the user only switched off, but not one with a value of theirs', () => {
    const off = (value: string) => row('a', value, { enabled: false });
    expect(rows([row('a', '1')], [off('1')], [])).toEqual({ merged: [], kept: [] });
    expect(rows([row('a', '1')], [off('2')], []).merged).toEqual([off('2')]);
  });

  it('never replaces a value that is stored as a secret', () => {
    const secret = row('a', '', { secret: true });
    const { merged, kept } = rows([row('a', '')], [secret], [row('a', 'example')]);
    expect(merged).toEqual([secret]);
    expect(kept).toEqual(['row a: example']);
  });

  it('knows a header in any case, and takes the spelling of the spec', () => {
    const { merged } = rows([row('x-id', '')], [row('x-id', 'mine')], [row('X-Id', '')], true);
    expect(rowsOf(merged)).toEqual({ 'X-Id': 'mine' });
  });

  it('treats rows with the same key as one list', () => {
    const tags = [row('tag', 'a'), row('tag', 'b')];
    const three = [...tags, row('tag', 'c')];
    expect(rows(tags, tags, three).merged.map(({ value }) => value)).toEqual(['a', 'b', 'c']);
    const mine = [row('tag', 'x'), row('q', ''), row('tag', 'b')];
    const { merged, kept } = rows(tags, mine, three);
    expect(merged.map(({ value }) => value)).toEqual(['x', '', 'b']);
    expect(kept).toEqual(['row tag: a, b, c']);
  });

  it('keeps a row that the user and the spec both added as the user has it', () => {
    const { merged, kept } = rows([], [row('a', 'mine')], [row('a', 'theirs')]);
    expect(rowsOf(merged)).toEqual({ a: 'mine' });
    expect(kept).toEqual([]);
  });

  const table: fc.Arbitrary<Record<string, string>> = fc.dictionary(
    fc.constantFrom('a', 'b', 'c', 'd'),
    fc.constantFrom('', '1', '2', '3')
  );
  it('never loses or hides an edit, and takes every change to an untouched row', () => {
    fc.assert(
      fc.property(table, table, table, (base, mine, theirs) => {
        const toRows = (values: Record<string, string>) =>
          Object.entries(values).map(([key, value]) => row(key, value));
        const { merged, kept } = rows(toRows(base), toRows(mine), toRows(theirs));
        const result = rowsOf(merged);
        for (const key of ['a', 'b', 'c', 'd']) {
          const isEdited = mine[key] !== base[key];
          expect(result[key]).toBe(isEdited ? mine[key] : theirs[key]);
          const isClash =
            isEdited &&
            mine[key] !== undefined &&
            base[key] !== undefined &&
            theirs[key] !== base[key] &&
            theirs[key] !== mine[key];
          expect(kept.some((line) => line.startsWith(`row ${key}:`))).toBe(isClash);
        }
      })
    );
  });
});

describe('mergeUrl', () => {
  const merge = (mine: string, theirs: string) => {
    const keep = vi.fn<Keep>();
    return [mergeUrl('{{baseUrl}}/users/{{id}}', mine, theirs, keep), keep.mock.calls.length];
  };
  const next = '{{baseUrl}}/v2/users/{{id}}';
  it.each([
    ['{{baseUrl}}/users/{{id}}', next, next, 0],
    ['{{staging}}/users/{{id}}', next, '{{staging}}/v2/users/{{id}}', 0],
    ['http://localhost:80/users/{{id}}', next, 'http://localhost:80/v2/users/{{id}}', 0],
    // Only the server differs in the spec: the user's own stays, and the review says so.
    ['{{staging}}/users/{{id}}', '{{baseUrl2}}/users/{{id}}', '{{staging}}/users/{{id}}', 1],
    // The path was edited too, so there is nothing safe to swap.
    ['{{baseUrl}}/admin/users/{{id}}', next, '{{baseUrl}}/admin/users/{{id}}', 1],
    ['{{baseUrl}}/users/42', next, '{{baseUrl}}/users/42', 1],
    ['{{baseUrl}}/users/42', '{{baseUrl}}/users/{{id}}', '{{baseUrl}}/users/42', 0],
  ])('%s, when the spec has %s, becomes %s', (mine, theirs, expected, kept) => {
    expect(merge(mine, theirs)).toEqual([expected, kept]);
  });
});

describe('mergeAuth', () => {
  it('sees an inline secret as its text', () => {
    const blank = { type: 'bearer' as const, bearer: { token: '' } };
    const stored = {
      type: 'bearer' as const,
      bearer: { token: { kind: 'inline' as const, value: '' } },
    };
    const basic = { type: 'basic' as const, basic: { username: '', password: '' } };
    expect(mergeAuth(blank, stored, basic, () => {})).toBe(basic);
    expect(sameContent(blank, stored)).toBe(true);
  });
});

describe('mergeBody', () => {
  const jsonBody = (raw: string): RequestBody => ({ type: 'json', raw });
  const merge = (base: RequestBody, mine: RequestBody, theirs: RequestBody) => {
    const kept: string[] = [];
    const body = mergeBody(base, mine, theirs, (field, spec) =>
      kept.push(spec === undefined ? field : `${field}: ${spec}`)
    );
    return { body, kept };
  };
  const mergeText = (base: string, mine: string, theirs: string) =>
    merge(jsonBody(base), jsonBody(mine), jsonBody(theirs));

  it('keeps the text as typed when the merge changes nothing in it', () => {
    const typed = '{ "a":1,\n"b":2 }';
    expect(mergeText('{"a":0}', typed, '{"a":0}').body.raw).toBe(typed);
    // Only formatted by the editor: not an edit.
    expect(mergeText('{"a": 0}', '{\n  "a": 0\n}', '{"a":5}').body.raw).toBe('{"a":5}');
  });

  it('merges nested objects and lists of one length', () => {
    const { body, kept } = mergeText(
      '{"items":[{"sku":"string"}],"x":1}',
      '{"items":[{"sku":"ABC"}],"x":1,"own":true}',
      '{"items":[{"sku":"string","qty":0}]}'
    );
    expect(JSON.parse(body.raw ?? '')).toEqual({ items: [{ sku: 'ABC', qty: 0 }], own: true });
    expect(kept).toEqual([]);
  });

  it('keeps a longer list whole', () => {
    const { body, kept } = mergeText('{"a":[1]}', '{"a":[1,2]}', '{"a":[9]}');
    expect(body.raw).toBe('{"a":[1,2]}');
    expect(kept).toEqual(['body field a: [9]']);
  });

  it('does not bring back a field that the user deleted', () => {
    const { body, kept } = mergeText('{"a":1,"b":1}', '{"a":1}', '{"a":1,"b":2,"c":3}');
    expect(JSON.parse(body.raw ?? '')).toEqual({ a: 1, c: 3 });
    expect(kept).toEqual([]);
  });

  it.each([
    ['a template that is not JSON', '{"id": {{orderId}}}'],
    ['a key that is there twice', '{"id":1,"id":2}'],
    ['a number spelled its own way', '{"id":1.0}'],
    ['an emptied body', ''],
  ])('leaves %s alone and says so', (_name, typed) => {
    const { body, kept } = mergeText('{"id":0}', typed, '{"id":0,"b":1}');
    expect(body.raw).toBe(typed);
    expect(kept).toHaveLength(1);
  });

  it('keeps every digit of a long number', () => {
    const { body } = mergeText('{"id":0}', '{"id":12345678901234567890}', '{"id":0,"b":1}');
    expect(body.raw).toContain('12345678901234567890');
    expect(body.raw).toContain('"b"');
  });

  it('merges form fields, and a picked file stays', () => {
    const file = (value: string) => ({ ...row('photo', value), type: 'file' as const });
    const text = (key: string, value: string) => ({ ...row(key, value), type: 'text' as const });
    const { body } = merge(
      { type: 'form-data', formData: [file('')] },
      { type: 'form-data', formData: [{ ...file('AAAA'), fileName: 'me.png' }] },
      { type: 'form-data', formData: [file(''), text('title', 'x')] }
    );
    expect(body.formData).toMatchObject([
      { key: 'photo', value: 'AAAA', fileName: 'me.png' },
      { key: 'title', value: 'x' },
    ]);
  });

  it('keeps the body when the spec changes its type under an edit', () => {
    const mine = jsonBody('{"a":2}');
    const { body, kept } = merge(jsonBody('{"a":1}'), mine, { type: 'xml', raw: '<a/>' });
    expect(body).toBe(mine);
    expect(kept).toEqual(['body: xml']);
  });

  it('keeps what the user filled in for another body type', () => {
    const own = [{ id: '1', key: 'a', value: 'b', enabled: true, type: 'text' as const }];
    const mine = { ...jsonBody('{"a":1}'), formData: own };
    expect(merge(jsonBody('{"a": 1}'), mine, jsonBody('{"a":1,"b":2}')).body).toEqual({
      type: 'json',
      raw: '{"a":1,"b":2}',
      formData: own,
    });
  });

  it('keeps the type that a form field was filled in for', () => {
    const field = (type: 'text' | 'file', value = '', more = {}): RequestBody => ({
      type: 'form-data',
      formData: [{ id: '1', key: 'doc', value, enabled: true, type, ...more }],
    });
    const typed = merge(field('text'), field('text', 'ABC'), field('file'));
    expect(typed.body).toEqual(field('text', 'ABC'));
    expect(typed.kept).toEqual(['form field doc: a file field']);
    const picked = field('file', 'QUJD', { fileName: 'a.pdf' });
    expect(merge(field('file'), picked, field('text')).body).toEqual(picked);
    expect(merge(field('text'), field('text'), field('file')).body).toEqual(field('file'));
  });

  type Json = string | Json[] | { [key: string]: Json };
  const { value: anyJson } = fc.letrec<{ value: Json }>((tie) => ({
    value: fc.oneof(
      { maxDepth: 3 },
      fc.constantFrom('x', 'y', 'z'),
      fc.array(tie('value'), { maxLength: 2 }),
      fc.dictionary(fc.constantFrom('a', 'b', 'c'), tie('value'))
    ),
  }));
  const leaves = (value: Json | undefined, path = ''): Map<string, string> =>
    value === undefined
      ? new Map()
      : typeof value === 'string'
        ? new Map([[path, value]])
        : new Map(
            Object.entries(value).flatMap(([key, entry]) => [...leaves(entry, `${path}/${key}`)])
          );

  it('never loses a value that the user typed', () => {
    fc.assert(
      fc.property(anyJson, anyJson, anyJson, (base, mine, theirs) => {
        const text = (value: Json) => JSON.stringify(value);
        const { body } = mergeText(text(base), text(mine), text(theirs));
        const before = leaves(base);
        const after = leaves(JSON.parse(body.raw ?? '') as Json);
        for (const [path, value] of leaves(mine)) {
          if (before.get(path) !== value) expect([path, after.get(path)]).toEqual([path, value]);
        }
      }),
      { numRuns: 500 }
    );
  });
});

describe('missingJsonFields', () => {
  it('lists fields by path', () => {
    const body = (raw: string): RequestBody => ({ type: 'json', raw });
    expect(missingJsonFields(body('{"a":{"b":1}}'), body('{"a":{"b":0,"c":0},"d":0}'))).toEqual([
      'a.c',
      'd',
    ]);
    expect(missingJsonFields(body('{{x}}'), body('{"a":0}'))).toEqual([]);
    expect(missingJsonFields({ type: 'none' }, body('{"a":0}'))).toEqual([]);
  });
});
