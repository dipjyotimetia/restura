import { describe, expect, it } from 'vitest';
import { transportFailure, withoutProxyWording } from './transport-failure';

describe('transportFailure', () => {
  it('adds the cause that fetch hides', () => {
    const err = new TypeError('fetch failed', {
      cause: new Error('connect ECONNREFUSED 127.0.0.1:1'),
    });
    expect(transportFailure(err)).toBe(
      'Proxy request failed: fetch failed connect ECONNREFUSED 127.0.0.1:1'
    );
  });

  it('never gives an empty reason', () => {
    expect(transportFailure(Object.assign(new Error(''), { code: 'Z_BUF_ERROR' }))).toBe(
      'Proxy request failed: Z_BUF_ERROR'
    );
    expect(transportFailure(new RangeError(''))).toBe('Proxy request failed: RangeError');
    expect(transportFailure('x')).toBe('Proxy request failed: Proxy request failed');
  });
});

describe('withoutProxyWording', () => {
  it('leaves only the reason, and other messages alone', () => {
    expect(
      withoutProxyWording('Proxy request failed: Request failed: connect ECONNREFUSED 127.0.0.1:1')
    ).toBe('connect ECONNREFUSED 127.0.0.1:1');
    expect(withoutProxyWording('Invalid URL: nope')).toBe('Invalid URL: nope');
  });
});
