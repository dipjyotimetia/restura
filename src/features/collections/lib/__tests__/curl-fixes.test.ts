import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '@/types';
import { importCurlCommand } from '../importers/curl';

const reqOf = (cmd: string): HttpRequest =>
  importCurlCommand(cmd).collection.items[0]!.request as HttpRequest;

describe('curl importer: URL without scheme / templates', () => {
  it('accepts a scheme-less URL as http://', () => {
    const r = reqOf('curl example.com/path?x=1');
    expect(r.url).toBe('http://example.com/path');
    expect(r.name).toBe('GET example.com');
    expect(r.params).toEqual([expect.objectContaining({ key: 'x', value: '1' })]);
  });

  it('accepts {{var}} placeholders', () => {
    const r = reqOf("curl '{{baseUrl}}/users?limit=5'");
    expect(r.url).toBe('{{baseUrl}}/users');
    expect(r.params).toEqual([expect.objectContaining({ key: 'limit', value: '5' })]);
  });

  it('still rejects garbage', () => {
    expect(() => importCurlCommand('curl http://')).toThrow();
  });
});

describe('curl importer: double-quote backslashes', () => {
  it('keeps backslashes that are not escapes', () => {
    const r = reqOf('curl https://a.test -H "X: C:\\path\\n"');
    expect(r.headers.find((h) => h.key === 'X')?.value).toBe('C:\\path\\n');
  });

  it('still unescapes \\" \\\\ \\$ and \\`', () => {
    const r = reqOf('curl https://a.test -H "X: a\\"b\\\\c\\$d\\`e"');
    expect(r.headers.find((h) => h.key === 'X')?.value).toBe('a"b\\c$d`e');
  });
});

describe('curl importer: empty headers', () => {
  it("imports -H 'X-Empty;' as an empty-valued header", () => {
    const r = reqOf("curl https://a.test -H 'X-Empty;'");
    expect(r.headers).toEqual([
      expect.objectContaining({ key: 'X-Empty', value: '', enabled: true }),
    ]);
  });

  it("does not import -H 'Accept:' as an enabled empty header", () => {
    const result = importCurlCommand("curl https://a.test -H 'Accept:'");
    const r = result.collection.items[0]!.request as HttpRequest;
    expect(r.headers.filter((h) => h.enabled && h.key === 'Accept')).toHaveLength(0);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

describe('curl importer: proxies', () => {
  const proxyOf = (args: string) => reqOf(`curl https://a.test ${args}`).settings?.proxy;

  it("uses curl's default port and keeps an explicit one", () => {
    expect(proxyOf('-x proxy.test')).toMatchObject({
      type: 'http',
      host: 'proxy.test',
      port: 1080,
    });
    expect(proxyOf('-x http://proxy.test:80')).toMatchObject({ port: 80 });
    expect(proxyOf('-x https://proxy.test')).toMatchObject({ type: 'https', port: 443 });
    expect(proxyOf('-x http://[::1]:3128')).toMatchObject({ host: '[::1]', port: 3128 });
  });

  it('keeps credentials from the proxy URL, percent-decoded', () => {
    expect(proxyOf('-x http://me:p%40ss@proxy.test:3128')).toMatchObject({
      host: 'proxy.test',
      port: 3128,
      auth: { username: 'me', password: 'p@ss' },
    });
    expect(proxyOf('-x http://me:100%@proxy.test:3128')?.auth?.password).toBe('100%');
  });

  it('maps every SOCKS spelling', () => {
    expect(proxyOf('-x socks5h://proxy.test')).toMatchObject({ type: 'socks5', port: 1080 });
    expect(proxyOf('-x socks4a://proxy.test')).toMatchObject({ type: 'socks4' });
    expect(proxyOf('--socks5-hostname proxy.test:9050')).toMatchObject({
      type: 'socks5',
      host: 'proxy.test',
      port: 9050,
    });
    expect(proxyOf('--socks4 proxy.test')).toMatchObject({ type: 'socks4' });
  });

  it('applies --proxy-user and the proxy auth scheme', () => {
    expect(proxyOf('-U me:secret --proxy-ntlm -x http://old:x@proxy.test:3128')?.auth).toEqual({
      username: 'me',
      password: 'secret',
      scheme: 'ntlm',
    });
    expect(proxyOf('--proxy-negotiate -x proxy.test')?.auth).toEqual({
      username: '',
      password: '',
      scheme: 'negotiate',
    });
  });

  it('warns about proxy credentials with no proxy, and refuses a bad address', () => {
    expect(importCurlCommand('curl https://a.test -U me:secret').warnings).toEqual([
      expect.objectContaining({ kind: 'unsupported-option' }),
    ]);
    expect(() => proxyOf('-x http://:3128')).toThrow('invalid proxy address');
  });
});

describe('curl importer: shell operators', () => {
  it.each(['&', ';', '|', '&&'])('keeps a quoted %s as data', (operator) => {
    expect(
      reqOf(`curl https://a.test -H 'Content-Type: text/plain' -d '${operator}'`).body.raw
    ).toBe(operator);
  });

  it('still refuses a chained command', () => {
    expect(() => reqOf('curl https://a.test; rm -rf x')).toThrow('Only one cURL command');
    expect(() => reqOf('curl https://a.test && ls')).toThrow('Only one cURL command');
  });
});
