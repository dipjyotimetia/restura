import { describe, expect, it } from 'vitest';
import type { KeyValue } from '../types';
import { dropRepeatedQuery } from './query-rows';

const row = (key: string, value: string, enabled = true): KeyValue => ({
  id: key,
  key,
  value,
  enabled,
});
const merge = (url: string, ...rows: KeyValue[]) => {
  const { url: left, params } = dropRepeatedQuery(url, rows);
  return [left, ...params.map((p) => `${p.enabled ? '' : '~'}${p.key}=${p.value}`)];
};

describe('dropRepeatedQuery', () => {
  it('keeps a query that is in the URL and in the rows once, as rows', () => {
    expect(merge('{{h}}/u?dry=true&x=a b#top', row('dry', 'true'), row('x', 'a b'))).toEqual([
      '{{h}}/u#top',
      'dry=true',
      'x=a b',
    ]);
  });

  it('keeps what only one side has', () => {
    expect(merge('http://h/u', row('a', '1'))).toEqual(['http://h/u', 'a=1']);
    expect(merge('http://h/u?a=1&b')).toEqual(['http://h/u?a=1&b']);
    expect(merge('http://h/u?a=1&b&c=3', row('c', '3'), row('d', '4'))).toEqual([
      'http://h/u?a=1&b',
      'c=3',
      'd=4',
    ]);
    expect(merge('http://h/u?a=1', row('z', '9'))).toEqual(['http://h/u?a=1', 'z=9']);
  });

  it('matches repeated names one by one', () => {
    expect(merge('/u?id=1&id=2&id=3', row('id', '2'), row('id', '1'))).toEqual([
      '/u?id=3',
      'id=2',
      'id=1',
    ]);
  });

  it('never counts a disabled or unnamed row as holding a URL pair', () => {
    expect(merge('/u?a=1', row('a', '1', false), row('', '1'))).toEqual(['/u?a=1', '~a=1', '=1']);
  });

  it('takes the value of the URL, which is what Bruno sends, escapes included', () => {
    expect(merge('/u?a=url', row('a', 'table'))).toEqual(['/u', 'a=url']);
    expect(merge('/u?a=', row('a', 'table'))).toEqual(['/u', 'a=']);
    expect(merge('/u?q=a%2Bb%20c&%E2%82=x', row('q', 'a+b c'), row('%E2%82', 'x'))).toEqual([
      '/u',
      'q=a%2Bb c',
      '%E2%82=x',
    ]);
    // What else the row says stays, and a name with a value is no longer without `=`.
    const flag = { ...row('a', '', true), nameOnly: true, description: 'why' };
    const { params } = dropRepeatedQuery('/u?a=1', [flag]);
    expect(params).toEqual([{ ...row('a', '1'), description: 'why' }]);
    expect(dropRepeatedQuery('/u?a', [row('a', 'table')]).params).toEqual([
      { ...row('a', ''), nameOnly: true },
    ]);
  });

  it('marks a name written without `=`, so `?wsdl` stays a flag', () => {
    const { params } = dropRepeatedQuery('http://h/u?wsdl&a=', [row('wsdl', ''), row('a', '')]);
    expect(params[0]).toHaveProperty('nameOnly', true);
    expect(params[1]).not.toHaveProperty('nameOnly');
  });
});
