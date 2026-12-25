import { describe, expect, it } from 'vitest';
import type { KeyValue } from '../types';
import { kvFromInternal, kvToInternal, queryFromInternal, splitParams } from './key-value';

describe('OpenCollection key-value rows', () => {
  it('round-trips enabled, disabled and described rows', () => {
    const row = { id: 'x', key: 'a', value: '1', enabled: false, description: 'd' };
    expect(kvFromInternal(row)).toEqual({
      name: 'a',
      value: '1',
      enabled: false,
      description: 'd',
    });
    expect(kvToInternal(kvFromInternal(row))).toMatchObject({
      key: 'a',
      value: '1',
      enabled: false,
      description: 'd',
    });
    expect(kvFromInternal({ id: 'y', key: 'b', value: '2', enabled: true })).toEqual({
      name: 'b',
      value: '2',
    });
  });

  it('tolerates the legacy `key` spelling and missing fields', () => {
    expect(kvToInternal({ key: 'legacy', enabled: 'yes' })).toMatchObject({
      key: 'legacy',
      value: '',
      enabled: true,
    });
    expect(kvToInternal(null)).toMatchObject({ key: '', value: '', enabled: true });
  });

  const split = (url: unknown, params?: unknown) => {
    const { url: base, params: rows } = splitParams(url, params);
    return [base, rows.map((row) => `${row.key}=${row.value}${row.enabled ? '' : ' off'}`)];
  };

  it('makes rows of a query written in the URL', () => {
    expect(split('https://h/echo?n={{rv}}&c=a%26b#top')).toEqual([
      'https://h/echo#top',
      ['n={{rv}}', 'c=a%26b'],
    ]);
    const rows = [
      { name: 'c', value: '1' },
      { name: 'c', value: '1', disabled: true },
      { name: 'd', value: '2' },
    ];
    // A pair listed in both places is one row, with the value that Bruno sends: the URL's.
    expect(split('https://h?c=1&d=9', rows)).toEqual(['https://h', ['c=1', 'c=1 off', 'd=9']]);
    expect(splitParams('/a?x=1', [{ name: 'id', value: '7', type: 'path' }]).pathVariables).toEqual(
      [expect.objectContaining({ key: 'id', value: '7' })]
    );
  });

  it('leaves a URL without a query, or with a name alone, as it is', () => {
    expect(split('https://h/a#b?c=1')).toEqual(['https://h/a#b?c=1', []]);
    expect(split('https://s3/bucket?versioning&a=1')).toEqual([
      'https://s3/bucket?versioning&a=1',
      [],
    ]);
    expect(split('https://h/a?')).toEqual(['https://h/a?', []]);
    expect(split(undefined)).toEqual(['', []]);
  });

  describe('names without `=`', () => {
    const row = (key: string, more: Partial<KeyValue> = {}): KeyValue => ({
      id: '',
      key,
      value: '',
      enabled: true,
      ...more,
    });
    const flag = (key: string, more: Partial<KeyValue> = {}) =>
      row(key, { nameOnly: true, ...more });
    const saved = (params: KeyValue[], url = 'https://h/e') => queryFromInternal({ url, params });
    const reloaded = (params: KeyValue[], url?: string) => {
      const file = saved(params, url);
      const read = splitParams(file.url, file.params);
      return { ...read, params: read.params.map((entry) => ({ ...entry, id: '' })) };
    };

    it.each(['wsdl', '{{flags}}', 'a{{ b.c }}', 'a%20b', 'geo:1,2'])(
      'are in the URL as typed, and one row again: %s',
      (name) => {
        expect(saved([flag(name)])).toEqual({ url: `https://h/e?${name}`, params: [] });
        expect(reloaded([flag(name)])).toEqual({ url: 'https://h/e', params: [flag(name)] });
      }
    );

    it.each([
      ['disabled', [flag('off', { enabled: false })]],
      ['with characters that end a name', [flag('a&b'), flag('x=y'), flag('#'), flag('{{a&b}}')]],
      ['of a pair as well', [flag('x'), row('x', { value: '5' }), flag('y')]],
    ])('stay rows when they are %s', (_what, params) => {
      expect(saved(params).url).toBe('https://h/e');
      expect(reloaded(params)).toEqual({ url: 'https://h/e', params });
    });

    it('move out of a URL whose query a row repeats, or the row would be lost', () => {
      const added = row('a', { value: '2' });
      expect(reloaded([added], 'https://h/e?versioning&a=1#top')).toEqual({
        url: 'https://h/e#top',
        params: [flag('versioning'), row('a', { value: '1' }), added],
      });
      expect(reloaded([row('b', { value: '2' })], 'https://h/e?versioning&a=1')).toEqual({
        url: 'https://h/e?versioning&a=1',
        params: [row('b', { value: '2' })],
      });
    });
  });
});
