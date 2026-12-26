import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '@/types';
import type { CookieItem } from '../cookieJar';
import { notSentText, planRequestCookies } from '../requestCookies';

const NOW = Date.parse('2026-01-01T00:00:00Z');

function cookie(key: string, over: Partial<CookieItem> = {}): CookieItem {
  return {
    id: over.id ?? key,
    key,
    value: 'v',
    domain: 'example.com',
    path: '/',
    secure: false,
    httpOnly: false,
    hostOnly: false,
    ...over,
  };
}

function request(over: Partial<HttpRequest>): HttpRequest {
  return {
    id: 'r',
    name: 'r',
    type: 'http',
    method: 'GET',
    url: 'http://api.example.com/v1/users',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...over,
  } as HttpRequest;
}

function plan(
  jar: CookieItem[],
  over: Partial<HttpRequest> = {},
  { values = {}, jarOff = false }: { values?: Record<string, string>; jarOff?: boolean } = {}
) {
  const scope = { values, resolveVariables: (text: string) => text };
  const result = planRequestCookies(request(over), scope, jar, jarOff, NOW);
  if (!result.ok) return result;
  return {
    host: result.host,
    sent: result.sent.map((c) => c.id),
    notSent: result.notSent.map((n) => [n.cookie.id, n.reason]),
  };
}

const header = (key: string, value: string, enabled = true) => ({ id: key, key, value, enabled });

describe('planRequestCookies', () => {
  it('sorts the site’s cookies into sent and not sent, and leaves other sites out', () => {
    const jar = [
      cookie('sent'),
      cookie('path', { path: '/admin' }),
      cookie('secure', { secure: true }),
      cookie('old', { expires: '2020-01-01T00:00:00Z' }),
      cookie('host', { hostOnly: true }),
      cookie('sibling', { domain: 'www.example.com' }),
      cookie('elsewhere', { domain: 'other.org' }),
    ];
    expect(plan(jar)).toEqual({
      host: 'api.example.com',
      sent: ['sent'],
      notSent: [
        ['path', 'path'],
        ['secure', 'secure'],
        ['old', 'expired'],
        ['host', 'host-only'],
        ['sibling', 'domain'],
      ],
    });
  });

  it('fills in variables and path variables, as a send does', () => {
    const jar = [cookie('a', { path: '/v2/42' })];
    const over = {
      url: '{{base}}/v2/:id',
      pathVariables: [{ id: 'p', key: 'id', value: '{{user}}', enabled: true }],
    };
    const values = { base: 'https://api.example.com', user: '42' };
    expect(plan(jar, over, { values })).toMatchObject({ sent: ['a'], notSent: [] });
  });

  it('gives a URL without a scheme the one a send gives it', () => {
    const jar = [cookie('a', { domain: 'localhost', secure: true })];
    expect(plan(jar, { url: 'localhost:3000/x' })).toMatchObject({ notSent: [['a', 'secure']] });
  });

  it('lets the request’s own Cookie header win, in any casing', () => {
    const jar = [cookie('a'), cookie('b')];
    const values = { name: 'cookie' };
    const headers = [header('{{name}}', 'a=mine'), header('Cookie', 'b=off', false)];
    expect(plan(jar, { headers }, { values })).toMatchObject({
      sent: ['b'],
      notSent: [['a', 'own-header']],
    });
  });

  it('counts an API key named Cookie as the request’s own header', () => {
    const auth = { type: 'api-key', apiKey: { key: 'Cookie', value: 'a=mine', in: 'header' } };
    const jar = [cookie('a')];
    expect(plan(jar, { auth: auth as HttpRequest['auth'] })).toMatchObject({
      notSent: [['a', 'own-header']],
    });
  });

  it('sends the more specific of two cookies with one name', () => {
    const jar = [cookie('a', { id: 'root' }), cookie('a', { id: 'deep', path: '/v1' })];
    expect(plan(jar)).toMatchObject({ sent: ['deep'], notSent: [['root', 'shadowed']] });
  });

  it('sends nothing while the jar is off', () => {
    const jar = [cookie('a'), cookie('b', { path: '/admin' })];
    expect(plan(jar, {}, { jarOff: true })).toMatchObject({
      sent: [],
      notSent: [
        ['a', 'jar-off'],
        ['b', 'path'],
      ],
    });
  });

  it('says why it can’t tell, without repeating the address', () => {
    expect(plan([], { url: ' ' })).toEqual({
      ok: false,
      problem: 'Enter a URL for this request first.',
    });
    expect(plan([], { url: 'https://{{host}}/x' })).toMatchObject({
      problem: expect.stringContaining('Unresolved variable {{host}}'),
    });
    expect(plan([], { url: 'http://h:{{port}}/' }, { values: { port: 's3cret' } })).toEqual({
      ok: false,
      problem: 'This request’s URL isn’t valid.',
    });
  });

  it('words every reason', () => {
    const c = cookie('sid', { path: '/admin' });
    expect(notSentText(c, 'expired')).toBe('it has expired');
    expect(notSentText(c, 'domain')).toBe('it belongs to example.com');
    expect(notSentText(c, 'host-only')).toContain('example.com only');
    expect(notSentText(c, 'path')).toContain('/admin');
    expect(notSentText(c, 'secure')).toContain('https');
    expect(notSentText(c, 'jar-off')).toContain('cookies are off');
    expect(notSentText(c, 'own-header')).toContain('own Cookie header sets sid');
    expect(notSentText(c, 'shadowed')).toContain('another sid cookie');
  });
});
