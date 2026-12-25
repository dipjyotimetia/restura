import { describe, expect, it } from 'vitest';
import {
  applySetCookies,
  type CookieItem,
  cookieSite,
  cookiesForUrl,
  jarMismatch,
  putCookie,
  responseCookieHops,
  storedCookiesForRedirects,
  withJarCookies,
} from './cookieJar';

const NOW = Date.parse('2026-01-01T00:00:00Z');
let n = 0;
const makeId = () => `id-${++n}`;
const store = (jar: CookieItem[], url: string, ...setCookies: string[]) =>
  applySetCookies(jar, [{ url, setCookies }], NOW, makeId);

describe('cookie jar — Max-Age (RFC 6265 §5.2.2)', () => {
  it('deletes a stored cookie on Max-Age=0', () => {
    const jar = store([], 'https://api.example.com/', 'sid=abc');
    expect(jar).toHaveLength(1);
    expect(store(jar, 'https://api.example.com/', 'sid=; Max-Age=0')).toEqual([]);
  });

  it('expires a cookie after Max-Age seconds', () => {
    const jar = store([], 'https://api.example.com/', 'sid=abc; Max-Age=1');
    expect(cookiesForUrl(jar, 'https://api.example.com/', NOW)).toHaveLength(1);
    expect(cookiesForUrl(jar, 'https://api.example.com/', NOW + 1_000)).toHaveLength(0);
  });

  it('lets Max-Age win over Expires', () => {
    const jar = store(
      [],
      'https://api.example.com/',
      'sid=abc; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Max-Age=0'
    );
    expect(jar).toEqual([]);
  });
});

describe('cookie jar — Domain attribute (RFC 6265 §5.3 step 6)', () => {
  it('rejects a Domain the request host does not domain-match', () => {
    expect(store([], 'https://api.example.com/', 'sid=x; Domain=evil.com')).toEqual([]);
  });

  it('rejects a public-suffix Domain', () => {
    expect(store([], 'https://api.example.co.uk/', 'sid=x; Domain=co.uk')).toEqual([]);
    expect(store([], 'https://api.example.com/', 'sid=x; Domain=com')).toEqual([]);
  });

  it('accepts a parent-domain Domain and sends it to subdomains', () => {
    const jar = store([], 'https://api.example.com/', 'sid=x; Domain=.example.com');
    expect(jar[0]).toMatchObject({ domain: 'example.com', hostOnly: false });
    expect(cookiesForUrl(jar, 'https://www.example.com/', NOW)).toHaveLength(1);
  });
});

describe('cookie jar — host-only and default path (RFC 6265 §5.1.4, §5.3)', () => {
  it('does not send a host-only cookie to subdomains', () => {
    const jar = store([], 'https://example.com/', 'sid=x');
    expect(jar[0]).toMatchObject({ domain: 'example.com', hostOnly: true });
    expect(cookiesForUrl(jar, 'https://example.com/', NOW)).toHaveLength(1);
    expect(cookiesForUrl(jar, 'https://sub.example.com/', NOW)).toHaveLength(0);
  });

  it('keeps legacy cookies without the flag matching subdomains', () => {
    const legacy: CookieItem = {
      id: 'l',
      key: 'sid',
      value: 'x',
      domain: 'example.com',
      path: '/',
      secure: false,
      httpOnly: false,
    };
    expect(cookiesForUrl([legacy], 'https://sub.example.com/', NOW)).toHaveLength(1);
  });

  it('defaults the path to the request directory', () => {
    const jar = store([], 'https://api.example.com/v1/users/42', 'sid=x');
    expect(jar[0]?.path).toBe('/v1/users');
    expect(cookiesForUrl(jar, 'https://api.example.com/v1/users/7', NOW)).toHaveLength(1);
    expect(cookiesForUrl(jar, 'https://api.example.com/v2', NOW)).toHaveLength(0);
  });
});

describe('cookie jar — request Cookie header', () => {
  it('merges case-insensitively and lets the user cookie win', () => {
    const out = withJarCookies({ cookie: 'a=user' }, [
      { key: 'a', value: 'jar' },
      { key: 'b', value: '2' },
    ]);
    expect(out).toEqual({ cookie: 'a=user; b=2' });
  });

  it('adds a Cookie header when the user wrote none', () => {
    expect(withJarCookies({}, [{ key: 'a', value: '1' }])).toEqual({ Cookie: 'a=1' });
  });
});

describe('responseCookieHops', () => {
  it('stores final-response cookies against the final URL when no hop list is given', () => {
    expect(
      responseCookieHops(
        { setCookies: ['a=1'], finalUrl: 'https://b.example/x' },
        'https://a.example/'
      )
    ).toEqual([{ url: 'https://b.example/x', setCookies: ['a=1'] }]);
  });
});

describe('cookie jar edge cases', () => {
  const cookie = (fields: Partial<CookieItem>): CookieItem => ({
    id: fields.key ?? 'c',
    key: 'c',
    value: 'v',
    domain: 'api.example.com',
    path: '/',
    secure: false,
    httpOnly: false,
    ...fields,
  });

  it('treats a missing path as the root path and sorts it after longer paths', () => {
    const jar = [cookie({ key: 'root', path: '' }), cookie({ key: 'deep', path: '/v1' })];
    expect(cookiesForUrl(jar, 'https://api.example.com/v1/x', 0).map((c) => c.key)).toEqual([
      'deep',
      'root',
    ]);
    expect(
      cookiesForUrl(
        [cookie({ key: 'a', path: '' }), cookie({ key: 'b', path: '' })],
        'https://api.example.com/',
        0
      )
    ).toHaveLength(2);
  });

  it('an unparseable expiry is a session cookie; a past one is not sent', () => {
    const now = Date.UTC(2030, 0, 1);
    const jar = [
      cookie({ key: 'session', expires: 'not a date' }),
      cookie({ key: 'gone', expires: new Date(now - 1000).toISOString() }),
    ];
    expect(cookiesForUrl(jar, 'https://api.example.com/', now).map((c) => c.key)).toEqual([
      'session',
    ]);
  });

  it('a response with neither hops nor Set-Cookie fields has no cookie hops', () => {
    expect(responseCookieHops({}, 'https://a.test/')).toEqual([]);
    expect(responseCookieHops({ cookieHops: [], setCookies: ['a=1'] }, 'https://a.test/')).toEqual([
      { url: 'https://a.test/', setCookies: ['a=1'] },
    ]);
  });

  it('withJarCookies returns the headers untouched when the jar has nothing to add', () => {
    const headers = { cookie: 'mine=1' };
    expect(withJarCookies(headers, [])).toBe(headers);
    expect(withJarCookies(headers, [{ key: 'jar', value: '2' }])).toEqual({
      cookie: 'mine=1; jar=2',
    });
  });
});

describe('cookie jar — identity and hosts', () => {
  const item = (over: Partial<CookieItem>): CookieItem => ({
    id: over.id ?? 'x',
    key: 'sid',
    value: 'v',
    domain: 'example.com',
    path: '/',
    secure: false,
    httpOnly: false,
    ...over,
  });

  it('sends a cookie back to an IPv6 host', () => {
    const jar = store([], 'http://[::1]:3000/', 'sid=x');
    expect(jar[0]?.domain).toBe('::1');
    expect(cookiesForUrl(jar, 'http://[::1]:3000/', NOW)).toHaveLength(1);
    // A script once stored the bracketed form.
    expect(cookiesForUrl([item({ domain: '[::1]' })], 'http://[::1]/', NOW)).toHaveLength(1);
  });

  it('keeps one cookie per name, domain and path, however the domain is written', () => {
    const jar = [item({ id: 'a', domain: '.Example.com' })];
    const next = store(jar, 'https://example.com/', 'sid=new; Path=/');
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: 'a', value: 'new', hostOnly: true });
  });

  it('puts a cookie in place of its own id and of a twin', () => {
    const jar = [item({ id: 'a' }), item({ id: 'b', key: 'other' }), item({ id: 'c', path: '/x' })];
    // Editing c into a's identity removes a and keeps the earlier position.
    const next = putCookie(jar, item({ id: 'c', value: 'edited', domain: '.EXAMPLE.com' }));
    expect(next.map((c) => [c.id, c.value, c.domain])).toEqual([
      ['c', 'edited', 'example.com'],
      ['b', 'v', 'example.com'],
    ]);
    expect(putCookie(jar, item({ id: 'd', key: 'new' }))).toHaveLength(4);
  });

  it('names the site a host belongs to', () => {
    expect(cookieSite('api.shop.example.co.uk')).toBe('example.co.uk');
    expect(cookieSite('127.0.0.1')).toBe('127.0.0.1');
    expect(cookieSite('db')).toBe('db');
  });

  it('says why a cookie stays out of a request', () => {
    const why = (cookie: CookieItem, url: string) => jarMismatch(cookie, new URL(url), NOW);
    expect(why(item({ domain: 'com' }), 'https://example.com/')).toBe('domain');
    expect(why(item({ path: '' }), 'https://example.com/')).toBeUndefined();
    expect(why(item({ expires: '2020-01-01T00:00:00Z' }), 'https://example.com/')).toBe('expired');
    expect(why(item({ expires: 'garbage' }), 'https://example.com/')).toBeUndefined();
  });
});

describe('a Domain that names a host nobody may share (RFC 6265 §5.3)', () => {
  it.each([
    ['http://localhost:3000/', 'localhost'],
    ['http://127.0.0.1/', '127.0.0.1'],
    ['https://my-app.pages.dev/', 'my-app.pages.dev'],
  ])('is kept for that host alone: %s', (url, domain) => {
    const jar = store([], url, `sid=abc; Domain=${domain}`);
    expect(cookiesForUrl(jar, url, NOW)).toHaveLength(1);
    expect(storedCookiesForRedirects(jar, NOW)[0]).toMatchObject({ domain, hostOnly: true });
  });
});

describe('the jar a redirect chain gets', () => {
  const jar = [
    ...store([], 'https://login.example.com/', 'idp=1; Path=/; Secure; Max-Age=60'),
    ...store([], 'https://api.example.com/', 'shared=2; Domain=example.com'),
    ...store([], 'https://other.test/', 'other=3'),
  ];

  it('holds every cookie that has not expired, with its scope', () => {
    expect(storedCookiesForRedirects(jar, NOW)).toEqual([
      {
        name: 'idp',
        value: '1',
        domain: 'login.example.com',
        hostOnly: true,
        path: '/',
        secure: true,
        expiresAt: NOW + 60_000,
      },
      expect.objectContaining({ name: 'shared', domain: 'example.com', hostOnly: false }),
      expect.objectContaining({ name: 'other', domain: 'other.test' }),
    ]);
    const later = storedCookiesForRedirects(jar, NOW + 61_000);
    expect(later.map(({ name }) => name)).toEqual(['shared', 'other']);
  });

  it('can be held to the site of the request', () => {
    const names = storedCookiesForRedirects(jar, NOW, 'https://www.example.com/x').map(
      (c) => c.name
    );
    expect(names).toEqual(['idp', 'shared']);
  });
});
