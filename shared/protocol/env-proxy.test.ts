import { describe, expect, it } from 'vitest';
import {
  isEnvProxyBypassed,
  matchesNoProxy,
  type ProxyEnv,
  parseProxyUrl,
  resolveEnvProxy,
  resolveNodeEnvProxy,
} from './env-proxy';

describe('matchesNoProxy', () => {
  it('returns false when NO_PROXY is unset or empty', () => {
    expect(matchesNoProxy('example.com', 443, undefined)).toBe(false);
    expect(matchesNoProxy('example.com', 443, '')).toBe(false);
  });

  it('matches everything for a bare *', () => {
    expect(matchesNoProxy('anything.internal', 80, '*')).toBe(true);
  });

  it('matches a host and its subdomains (suffix semantics)', () => {
    expect(matchesNoProxy('example.com', 443, 'example.com')).toBe(true);
    expect(matchesNoProxy('api.example.com', 443, 'example.com')).toBe(true);
    expect(matchesNoProxy('notexample.com', 443, 'example.com')).toBe(false);
  });

  it('accepts a leading dot', () => {
    expect(matchesNoProxy('api.example.com', 443, '.example.com')).toBe(true);
    expect(matchesNoProxy('example.com', 443, '.example.com')).toBe(true);
  });

  it('honours an optional :port qualifier', () => {
    expect(matchesNoProxy('example.com', 8080, 'example.com:8080')).toBe(true);
    expect(matchesNoProxy('example.com', 443, 'example.com:8080')).toBe(false);
  });

  it('splits on commas and whitespace', () => {
    expect(matchesNoProxy('b.com', 443, 'a.com, b.com  c.com')).toBe(true);
  });
});

describe('resolveEnvProxy', () => {
  const target = (u: string) => new URL(u);

  it('returns undefined when no proxy var is set', () => {
    expect(resolveEnvProxy(target('https://example.com'), {})).toBeUndefined();
  });

  it('uses HTTPS_PROXY for https targets and HTTP_PROXY for http targets', () => {
    const env = { HTTPS_PROXY: 'http://proxy:3128', HTTP_PROXY: 'http://other:9999' };
    expect(resolveEnvProxy(target('https://example.com'), env)).toMatchObject({
      type: 'http',
      host: 'proxy',
      port: 3128,
    });
    expect(resolveEnvProxy(target('http://example.com'), env)).toMatchObject({
      host: 'other',
      port: 9999,
    });
  });

  it('falls back to the lowercase var only when the uppercase is unset', () => {
    expect(
      resolveEnvProxy(target('http://example.com'), { http_proxy: 'http://p:1' })
    ).toMatchObject({ host: 'p', port: 1 });
    expect(
      resolveEnvProxy(target('http://example.com'), {
        HTTP_PROXY: 'http://upper:1',
        http_proxy: 'http://lower:2',
      })
    ).toMatchObject({ host: 'upper' });
  });

  it('respects NO_PROXY bypass', () => {
    const env = { HTTPS_PROXY: 'http://proxy:3128', NO_PROXY: 'example.com' };
    expect(resolveEnvProxy(target('https://example.com'), env)).toBeUndefined();
    expect(resolveEnvProxy(target('https://other.com'), env)).toMatchObject({ host: 'proxy' });
  });

  it('parses embedded credentials', () => {
    const env = { HTTP_PROXY: 'http://user:p%40ss@proxy:3128' };
    expect(resolveEnvProxy(target('http://example.com'), env)).toMatchObject({
      host: 'proxy',
      port: 3128,
      auth: { username: 'user', password: 'p@ss' },
    });
  });

  it('defaults the proxy port from its scheme and accepts host-only values', () => {
    expect(
      resolveEnvProxy(target('http://example.com'), { HTTP_PROXY: 'proxy:8080' })
    ).toMatchObject({ type: 'http', host: 'proxy', port: 8080 });
    expect(
      resolveEnvProxy(target('http://example.com'), { HTTP_PROXY: 'https://secure-proxy' })
    ).toMatchObject({ type: 'https', port: 443 });
  });

  it('rejects a non-HTTP(S) proxy scheme instead of using it as HTTP CONNECT', () => {
    const run = (env: ProxyEnv, url = 'https://example.com') => {
      try {
        return resolveEnvProxy(target(url), env);
      } catch (err) {
        return (err as Error).message;
      }
    };
    expect(run({ HTTPS_PROXY: 'socks5://user:secret@proxy:1080' })).toMatchInlineSnapshot(
      `"Unsupported proxy scheme "socks5:" in HTTPS_PROXY: only http:// and https:// proxies are supported here. Configure a SOCKS proxy in the desktop app Settings, or exclude this host with NO_PROXY."`
    );
    expect(run({ http_proxy: 'socks4://proxy:1080' }, 'http://example.com')).toMatchInlineSnapshot(
      `"Unsupported proxy scheme "socks4:" in HTTP_PROXY: only http:// and https:// proxies are supported here. Configure a SOCKS proxy in the desktop app Settings, or exclude this host with NO_PROXY."`
    );
    // NO_PROXY still wins: a bypassed target never consults the scheme.
    expect(run({ HTTPS_PROXY: 'socks5://proxy:1080', NO_PROXY: 'example.com' })).toBeUndefined();
  });

  it('returns undefined for a malformed proxy URL', () => {
    expect(
      resolveEnvProxy(target('http://example.com'), { HTTP_PROXY: 'http://[bad' })
    ).toBeUndefined();
  });
});

describe('NO_PROXY as companies write it', () => {
  it.each([
    ['10.1.2.3', 443, '10.0.0.0/8', true],
    ['11.1.2.3', 443, '10.0.0.0/8', false],
    ['10.1.2.3', 443, '10.0.0.0/33', false],
    ['api.corp.test', 443, '*.corp.test', true],
    ['corp.test', 443, 'corp.test.', true],
    ['corp.test.', 443, 'corp.test', true],
    ['[fd00::1]', 443, 'fd00::1', true],
    ['[fd00::1]', 443, '[fd00::1]:443', true],
    ['[fd00::1]', 8443, '[fd00::1]:443', false],
  ])('%s:%i against %s is %s', (host, port, list, expected) => {
    expect(matchesNoProxy(host, port, list)).toBe(expected);
  });
});

describe('the Node backends (CLI and self-host)', () => {
  const proxy = { type: 'http', host: 'upper', port: 1 };

  it('reads the variables in the order undici does, skipping empty ones', () => {
    const env = { HTTPS_PROXY: 'http://upper:1', https_proxy: '' };
    expect(resolveNodeEnvProxy(new URL('wss://a.test'), env)).toEqual(proxy);
    expect(
      resolveNodeEnvProxy(new URL('https://a.test'), { ...env, https_proxy: 'http://lower:2' })
    ).toMatchObject({ host: 'lower' });
    // undici falls back to HTTP_PROXY for https:// targets.
    expect(
      resolveNodeEnvProxy(new URL('https://a.test'), { HTTP_PROXY: 'http://upper:1' })
    ).toEqual(proxy);
    expect(resolveNodeEnvProxy(new URL('http://a.test'), env)).toBeUndefined();
  });

  it('goes direct to this machine and to NO_PROXY matches', () => {
    const env = { HTTP_PROXY: 'http://upper:1', no_proxy: '10.0.0.0/8, corp.test' };
    for (const url of ['http://localhost:3000', 'http://127.0.0.1', 'http://[::1]:8080']) {
      expect(isEnvProxyBypassed(new URL(url), env)).toBe(true);
    }
    expect(resolveNodeEnvProxy(new URL('ws://10.2.3.4'), env)).toBeUndefined();
    expect(resolveNodeEnvProxy(new URL('wss://api.corp.test'), env)).toBeUndefined();
    expect(resolveNodeEnvProxy(new URL('ws://other.test'), env)).toEqual(proxy);
  });

  it('keeps a password holding a bare percent sign', () => {
    expect(parseProxyUrl('http://u:50%@p:8080', '--proxy', {})?.auth).toEqual({
      username: 'u',
      password: '50%',
    });
  });
});
