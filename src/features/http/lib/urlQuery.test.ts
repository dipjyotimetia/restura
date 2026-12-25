import { describe, expect, it } from 'vitest';
import type { KeyValue } from '@/types';
import { applyUrlInput, buildDisplayUrl, looksLikeCurl, parseQuery, splitUrl } from './urlQuery';

const row = (key: string, value: string, extra: Partial<KeyValue> = {}): KeyValue => ({
  id: `id-${key}`,
  key,
  value,
  enabled: true,
  ...extra,
});

let n = 0;
const makeId = () => `new-${++n}`;

describe('splitUrl', () => {
  it('separates base, query and fragment', () => {
    expect(splitUrl('https://x.dev/p?a=1&b=2#top')).toEqual({
      base: 'https://x.dev/p',
      query: 'a=1&b=2',
      hash: '#top',
    });
    expect(splitUrl('https://x.dev/p#a?b')).toEqual({
      base: 'https://x.dev/p',
      query: '',
      hash: '#a?b',
    });
  });
});

describe('parseQuery', () => {
  it('keeps escapes, malformed ones and "+" exactly as typed, allows empty values', () => {
    // Stored as typed because they are sent as typed: decoding `%2B` to `+`
    // would put a space on the wire.
    expect(parseQuery('q=a%20b&pct=100%&plus=a+b&flag&&x=&e=%2B')).toEqual([
      { key: 'q', value: 'a%20b' },
      { key: 'pct', value: '100%' },
      { key: 'plus', value: 'a+b' },
      { key: 'flag', value: '', nameOnly: true },
      { key: 'x', value: '' },
      { key: 'e', value: '%2B' },
    ]);
  });
});

describe('buildDisplayUrl', () => {
  it('appends enabled, keyed params and skips disabled or empty-key rows', () => {
    const params = [
      row('a', '1'),
      row('off', 'x', { enabled: false }),
      row('', 'orphan'),
      row('flag', '', { nameOnly: true }),
      row('empty', ''),
    ];
    // The bar shows what is sent: a `=` only where there is one.
    expect(buildDisplayUrl('https://x.dev/p#h', params)).toBe('https://x.dev/p?a=1&flag&empty=#h');
  });

  it('keeps a legacy query already stored in the URL', () => {
    expect(buildDisplayUrl('https://x.dev/?legacy=1', [row('a', '1')])).toBe(
      'https://x.dev/?legacy=1&a=1'
    );
  });

  it('escapes only characters that would change the re-parse and keeps {{vars}}', () => {
    const params = [row('k=1', 'a&b#c'), row('lit', 'a%20b'), row('v', '{{token}}')];
    expect(buildDisplayUrl('https://x.dev', params)).toBe(
      'https://x.dev?k%3D1=a%26b%23c&lit=a%20b&v={{token}}'
    );
  });
});

describe('applyUrlInput', () => {
  it('keeps a name typed without "=", and drops the mark once a "=" is typed', () => {
    const typed = applyUrlInput('https://x.dev/svc?wsdl&a=1', [], makeId).params;
    expect(typed.map((p) => [p.key, p.nameOnly])).toEqual([
      ['wsdl', true],
      ['a', undefined],
    ]);
    const same = applyUrlInput('https://x.dev/svc?wsdl&a=1', typed, makeId).params;
    expect(same[0]).toBe(typed[0]);
    const [edited] = applyUrlInput('https://x.dev/svc?wsdl=&a=1', typed, makeId).params;
    expect(edited).toEqual({ id: typed[0]?.id, key: 'wsdl', value: '', enabled: true });
  });

  it('moves the query into params and strips it from the stored URL', () => {
    const out = applyUrlInput('https://x.dev/p?a=1&b=two#h', [], makeId);
    expect(out.url).toBe('https://x.dev/p#h');
    expect(out.params.map((p) => [p.key, p.value, p.enabled])).toEqual([
      ['a', '1', true],
      ['b', 'two', true],
    ]);
  });

  it('matches rows by key when more than one pair changed, and appends a value without a key', () => {
    const params = [row('a', '1'), row('b', '2')];
    const out = applyUrlInput('https://x.dev/p?b=3&a=1&=x&=', params, makeId, 'https://x.dev/p');
    expect(out.params.map((p) => [p.id.replace(/^new-.*/, 'new'), p.key, p.value])).toEqual([
      ['id-b', 'b', '3'],
      ['id-a', 'a', '1'],
      ['new', '', 'x'],
    ]);
    const swapped = applyUrlInput('https://x.dev/p?b=2&a=1', params, makeId, 'https://x.dev/p');
    expect(swapped.params).toEqual([params[1], params[0]]);
  });

  it('sends params in the order of the bar and leaves the other rows where they were', () => {
    const off = (key: string) => row(key, 'x', { enabled: false });
    const params = [off('first'), row('b', '2'), off('after-b'), off('after-b-2'), row('c', '3')];
    const out = applyUrlInput('https://x.dev/p?a=1&c=3&b=2', params, makeId, 'https://x.dev/p');
    expect(out.params.map((p) => p.key)).toEqual(['first', 'a', 'c', 'b', 'after-b', 'after-b-2']);
    expect(buildDisplayUrl(out.url, out.params)).toBe('https://x.dev/p?a=1&c=3&b=2');
  });

  it('trims what is typed, not the spaces a value ends in', () => {
    expect(applyUrlInput(' https://x.dev/p?a=1 ', [], makeId).params).toMatchObject([
      { key: 'a', value: '1' },
    ]);
    const params = [row('q', '  x  ')];
    const shown = buildDisplayUrl('https://x.dev/p', params);
    expect(shown).toBe('https://x.dev/p?q=  x%20%20');
    expect(
      applyUrlInput(shown.replace('/p', '/p2'), params, makeId, 'https://x.dev/p').params
    ).toEqual(params);
  });

  it('keeps ids, descriptions and positions of matched rows and preserves disabled rows', () => {
    const params = [
      row('a', '1', { description: 'first' }),
      row('off', 'x', { enabled: false }),
      row('b', '2'),
    ];
    const out = applyUrlInput('https://x.dev?a=9&b=2&c=3', params, makeId);
    expect(out.params[0]).toEqual({ ...params[0], value: '9' });
    expect(out.params[1]).toBe(params[1]);
    expect(out.params[2]).toBe(params[2]);
    expect(out.params[3]).toMatchObject({ key: 'c', value: '3', enabled: true });
  });

  it('removes enabled rows the user deleted from the URL', () => {
    const out = applyUrlInput('https://x.dev', [row('a', '1'), row('b', '2')], makeId);
    expect(out.params).toEqual([]);
  });

  it('matches duplicate keys in order', () => {
    const params = [row('tag', 'x', { id: 't1' }), row('tag', 'y', { id: 't2' })];
    const out = applyUrlInput('https://x.dev?tag=x&tag=z', params, makeId);
    expect(out.params.map((p) => [p.id, p.value])).toEqual([
      ['t1', 'x'],
      ['t2', 'z'],
    ]);
  });

  describe('typed one key at a time', () => {
    const type = (states: string[], start: KeyValue[]) =>
      states.reduce((params, query) => {
        const out = applyUrlInput(`https://x.dev${query}`, params, makeId);
        expect(out.url).toBe('https://x.dev');
        return out.params;
      }, start);
    const start = [
      row('off', '0', { enabled: false }),
      row('name', 'x', { description: 'who' }),
      row('page', '2'),
    ];

    it('renaming a key keeps the row, its description and the disabled rows', () => {
      const out = type(
        ['?nam=x&page=2', '?n=x&page=2', '?=x&page=2', '?t=x&page=2', '?title=x&page=2'],
        start
      );
      expect(out).toEqual([start[0], { ...start[1], key: 'title' }, start[2]]);
    });

    it('keeps the row of a key typed through the name of another param', () => {
      const rows = [row('ab', '1', { description: 'first' }), row('a', '2')];
      const out = type(['?a=1&a=2', '?ac=1&a=2'], rows);
      expect(out).toEqual([{ ...rows[0], key: 'ac' }, rows[1]]);
    });

    it('deleting a param from either end leaves no row behind', () => {
      expect(type(['?name=&page=2', '?name&page=2', '?&page=2', '?page=2'], start)).toEqual([
        start[0],
        start[2],
      ]);
      expect(type(['?=x&page=2', '?=&page=2', '?&page=2', '?page=2'], start)).toEqual([
        start[0],
        start[2],
      ]);
      expect(type(['?=x&page=2', '?x&page=2', '?&page=2'], start)).toEqual([start[0], start[2]]);
    });

    it('keeps a row being filled in in the table', () => {
      const blank = row('', '', { id: 'blank' });
      const valueOnly = row('', 'v', { id: 'half' });
      const out = type(['?a', '?a=', '?a=1'], [blank, valueOnly]);
      expect(out.slice(0, 2)).toEqual([blank, valueOnly]);
      expect(out.slice(2)).toEqual([expect.objectContaining({ key: 'a', value: '1' })]);
    });
  });

  it('a pasted query does not inherit the description of an unrelated param', () => {
    const out = applyUrlInput('https://x.dev?z=9', [row('a', '1', { description: 'd' })], makeId);
    expect(out.params).toEqual([expect.objectContaining({ key: 'z', value: '9' })]);
    expect(out.params[0]).not.toHaveProperty('description');
  });

  it('a param pasted with another URL is not a rename, whatever its value', () => {
    const page = row('page', '1', { description: 'page no' });
    const paste = (rows: KeyValue[], text: string) =>
      applyUrlInput(text, rows, makeId, 'https://a').params;
    const [token, ...rest] = paste([page], 'https://b/?token=1');
    expect(token).toMatchObject({ key: 'token', value: '1' });
    expect(token).not.toHaveProperty('description');
    expect(rest).toEqual([]);
    // The same name is still the same param, and editing one URL still renames.
    expect(paste([page], 'https://b/?page=2')).toEqual([{ ...page, value: '2' }]);
    expect(paste([page], 'https://a?token=1')).toEqual([{ ...page, key: 'token' }]);
  });

  it('round-trips display text without changing the request', () => {
    const params = [row('q', 'a b&c'), row('lit', '50%'), row('v', '{{x}}'), row('flag', '')];
    const display = buildDisplayUrl('https://x.dev/p', params);
    const out = applyUrlInput(display, params, makeId);
    expect(out.url).toBe('https://x.dev/p');
    expect(out.params).toEqual(params);
  });
});

describe('looksLikeCurl', () => {
  it('detects curl commands only', () => {
    expect(looksLikeCurl("  curl -X POST 'https://x.dev'")).toBe(true);
    expect(looksLikeCurl('curl.exe https://x.dev')).toBe(true);
    expect(looksLikeCurl('https://x.dev/curl ')).toBe(false);
    expect(looksLikeCurl('curly')).toBe(false);
  });
});
