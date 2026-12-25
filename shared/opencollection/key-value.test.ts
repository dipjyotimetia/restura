import { describe, expect, it } from 'vitest';
import { kvFromInternal, kvToInternal, urlAndParams } from './key-value';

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
    const { url: base, params: rows } = urlAndParams(url, params);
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
    // A pair listed in both places is one row; one with another value is its own.
    expect(split('https://h?c=1&d=9', rows)).toEqual([
      'https://h',
      ['d=9', 'c=1', 'c=1 off', 'd=2'],
    ]);
    expect(
      urlAndParams('/a?x=1', [{ name: 'id', value: '7', type: 'path' }]).pathVariables
    ).toEqual([expect.objectContaining({ key: 'id', value: '7' })]);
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
});
