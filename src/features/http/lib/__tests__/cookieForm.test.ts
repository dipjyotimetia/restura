import { describe, expect, it } from 'vitest';
import {
  blankDraft,
  type CookieDraft,
  checkDraft,
  draftFromLine,
  draftOf,
  readCookieDomain,
  toLocalInput,
} from '../cookieForm';
import type { CookieItem } from '../cookieJar';

const NOW = Date.parse('2026-01-01T00:00:00Z');
const draft = (over: Partial<CookieDraft> = {}): CookieDraft => ({
  ...blankDraft('api.example.com', NOW),
  key: 'sid',
  value: 'abc',
  ...over,
});
const check = (over: Partial<CookieDraft>, original?: CookieItem) =>
  checkDraft(draft(over), original, NOW);

describe('checkDraft', () => {
  it('makes a session cookie for this host only by default', () => {
    expect(check({}).cookie).toEqual({
      key: 'sid',
      value: 'abc',
      domain: 'api.example.com',
      path: '/',
      secure: false,
      httpOnly: false,
      hostOnly: true,
    });
  });

  it.each([
    ['', /Enter a name/],
    ['a b', /can’t contain/],
    ['a=b', /can’t contain/],
    ['a;b', /can’t contain/],
    ['ключ', /can’t contain/],
  ])('refuses the name %j', (key, message) => {
    const { errors, cookie } = check({ key });
    expect(errors.key).toMatch(message);
    expect(cookie).toBeUndefined();
  });

  it('warns about names and values RFC 6265 leaves out, but keeps them', () => {
    const { errors, hints, cookie } = check({ key: 'user[name]', value: '{"a": 1}' });
    expect(errors).toEqual({});
    expect(hints.key).toMatch(/RFC 6265/);
    expect(hints.value).toMatch(/RFC 6265/);
    expect(cookie?.value).toBe('{"a": 1}');
    expect(check({ value: '"quoted"' }).hints).toEqual({});
  });

  it.each(['a;b', 'naïve', 'a\nb'])('refuses the value %j', (value) => {
    expect(check({ value }).errors.value).toMatch(/Percent-encode/);
  });

  it('trims a value, allows an empty one, and warns about variables and size', () => {
    expect(check({ value: ' x ' }).cookie?.value).toBe('x');
    expect(check({ value: '' }).cookie?.value).toBe('');
    expect(check({ value: '{{token}}' }).hints.value).toMatch(/Variables/);
    expect(check({ value: 'x'.repeat(4097) }).hints.value).toMatch(/4 KB/);
  });

  it.each(['com', 'co.uk', 'github.io'])('refuses the public suffix %s', (domain) => {
    expect(check({ domain }).errors.domain).toMatch(/public suffix/);
  });

  it('keeps a single-name host, for that host only', () => {
    expect(check({ domain: 'api' }).cookie?.domain).toBe('api');
    expect(check({ domain: 'api', hostOnly: false }).errors.domain).toMatch(/This host only/);
    expect(check({ domain: 'localhost', hostOnly: false }).cookie?.hostOnly).toBe(false);
  });

  it('stores an IP cookie as host-only', () => {
    expect(check({ domain: '10.0.0.1', hostOnly: false }).cookie?.hostOnly).toBe(true);
  });

  it.each(['foo', '/a b', '/a;b', '/a?b', '/é'])('refuses the path %j', (path) => {
    expect(check({ path }).errors.path).toMatch(/starts with/);
  });

  it('reads an empty path as /', () => {
    expect(check({ path: ' ' }).cookie?.path).toBe('/');
  });

  it('checks the expiry only when there is one', () => {
    expect(check({ persistent: false, expires: '' }).errors).toEqual({});
    expect(check({ persistent: true, expires: '' }).errors.expires).toMatch(/Enter a date/);
    expect(check({ persistent: true, expires: '2020-01-01T00:00' }).errors.expires).toMatch(
      /passed/
    );
    const at = NOW + 3_600_000;
    expect(check({ persistent: true, expires: toLocalInput(at) }).cookie?.expires).toBe(
      new Date(at).toISOString()
    );
  });

  it('never refuses what a server set while it stays as it was', () => {
    const stored: CookieItem = {
      id: 'x',
      key: 'a b',
      value: 'é; ',
      domain: '.Example.com',
      path: '',
      expires: '2026-06-01T10:20:30.456Z',
      secure: true,
      httpOnly: true,
    };
    const opened = draftOf(stored, NOW);
    expect(opened).toMatchObject({ persistent: true, hostOnly: false, path: '/' });
    const { cookie, errors } = checkDraft(opened, stored, NOW);
    expect(errors).toEqual({});
    // Milliseconds survive: the field shows whole seconds.
    expect(cookie).toMatchObject({
      key: 'a b',
      value: 'é; ',
      domain: 'example.com',
      expires: stored.expires,
    });
    expect(checkDraft({ ...opened, value: 'é' }, stored, NOW).errors.value).toBeDefined();
    const { expires: _expires, ...session } = stored;
    expect(draftOf({ ...session, hostOnly: true }, NOW)).toMatchObject({
      persistent: false,
      hostOnly: true,
    });
  });
});

describe('readCookieDomain', () => {
  it.each([
    ['API.Example.com', 'api.example.com'],
    ['.example.com', 'example.com'],
    ['https://example.com:8443/path?q', 'example.com'],
    ['localhost:3000', 'localhost'],
    ['127.0.0.1:8080', '127.0.0.1'],
    ['::1', '::1'],
    ['[::1]:3000', '::1'],
    ['münchen.de', 'xn--mnchen-3ya.de'],
    ['my_host.local', 'my_host.local'],
  ])('reads %s as %s', (text, host) => {
    expect(readCookieDomain(text)).toEqual({ host });
  });

  it.each(['', '  ', 'a b.com', '*.example.com', '{{host}}', 'example.com:port'])(
    'refuses %j',
    (text) => {
      expect(readCookieDomain(text)).toHaveProperty('error');
    }
  );

  it('says what is stored when the field held more than a host', () => {
    expect(check({ domain: 'localhost:3000' }).hints.domain).toMatch(/Saved as localhost/);
    expect(check({ domain: '.example.com' }).hints.domain).toBeUndefined();
    expect(check({ domain: '[::1]' }).hints.domain).toBeUndefined();
  });
});

describe('draftFromLine', () => {
  const read = (line: string) => draftFromLine(line, draft(), NOW);

  it('reads a Set-Cookie line with its attributes', () => {
    expect(
      read('Set-Cookie: t=a=b; Domain=.example.com; Path=/v1; Max-Age=60; Secure; HttpOnly')
    ).toEqual({
      ignored: [],
      draft: {
        key: 't',
        value: 'a=b',
        domain: '.example.com',
        hostOnly: false,
        path: '/v1',
        persistent: true,
        expires: toLocalInput(NOW + 60_000),
        secure: true,
        httpOnly: true,
      },
    });
  });

  it('keeps the form’s domain and the default path for a bare pair', () => {
    expect(read('t=1')?.draft).toMatchObject({
      domain: 'api.example.com',
      hostOnly: true,
      path: '/',
      persistent: false,
      secure: false,
    });
    expect(read('t=1; Path=relative')?.draft.path).toBe('/');
    expect(read('t=1; Expires=Wed, 21 Oct 2037 07:28:00 GMT; SameSite=Lax')).toMatchObject({
      ignored: [],
      draft: { persistent: true },
    });
  });

  it('names the pairs it did not read', () => {
    expect(read('Cookie: a=1; b=2; c=3')?.ignored).toEqual(['b', 'c']);
  });

  it('is undefined without a pair', () => {
    expect(read('=x')).toBeUndefined();
  });
});
