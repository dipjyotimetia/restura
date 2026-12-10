import { describe, expect, it } from 'vitest';
import { parseDeepLink } from './deep-link';

const id = 'AbCdEfGhIjKlMnOpQrStUvWx';
const key = 'K'.repeat(43);
const origin = encodeURIComponent('https://share.example.com');

describe('parseDeepLink: share', () => {
  it('parses restura://share with an https origin', () => {
    expect(parseDeepLink(`restura://share?origin=${origin}&id=${id}&k=${key}`)).toEqual({
      kind: 'share',
      origin: 'https://share.example.com',
      id,
      key,
    });
  });

  it('carries an optional split API origin (a=)', () => {
    const api = encodeURIComponent('https://api.share.example.com');
    expect(parseDeepLink(`restura://share?origin=${origin}&a=${api}&id=${id}&k=${key}`)).toEqual({
      kind: 'share',
      origin: 'https://share.example.com',
      api: 'https://api.share.example.com',
      id,
      key,
    });
    expect(
      parseDeepLink(
        `restura://share?origin=${origin}&a=${encodeURIComponent('https://10.0.0.2')}&id=${id}&k=${key}`
      )
    ).toBeNull();
    expect(parseDeepLink(`restura://share?origin=${origin}&a=&id=${id}&k=${key}`)).toBeNull();
  });

  it.each([
    [
      'http origin',
      `restura://share?origin=${encodeURIComponent('http://example.com')}&id=${id}&k=${key}`,
    ],
    [
      'loopback http origin',
      `restura://share?origin=${encodeURIComponent('http://localhost:3000')}&id=${id}&k=${key}`,
    ],
    [
      'origin with a path',
      `restura://share?origin=${encodeURIComponent('https://example.com/x')}&id=${id}&k=${key}`,
    ],
    [
      'origin with credentials',
      `restura://share?origin=${encodeURIComponent('https://a:b@example.com')}&id=${id}&k=${key}`,
    ],
    [
      'private origin',
      `restura://share?origin=${encodeURIComponent('https://10.0.0.1')}&id=${id}&k=${key}`,
    ],
    ['missing key', `restura://share?origin=${origin}&id=${id}`],
    ['short key', `restura://share?origin=${origin}&id=${id}&k=abc`],
    ['bad id', `restura://share?origin=${origin}&id=a/b&k=${key}`],
    ['duplicate key', `restura://share?origin=${origin}&id=${id}&k=${key}&k=${key}`],
    ['unknown param', `restura://share?origin=${origin}&id=${id}&k=${key}&x=1`],
    ['hash', `restura://share?origin=${origin}&id=${id}#k=${key}`],
  ])('rejects %s', (_label, url) => {
    expect(parseDeepLink(url)).toBeNull();
  });
});
