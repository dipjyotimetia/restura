import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type CookieItem, persistableCookies, useCookieStore } from '../useCookieStore';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

function makeCookie(overrides: Partial<CookieItem> & Pick<CookieItem, 'domain'>): CookieItem {
  return {
    id: `${overrides.domain}-${overrides.key ?? 'k'}-${overrides.path ?? '/'}`,
    key: 'sid',
    value: 'abc',
    path: '/',
    secure: false,
    httpOnly: false,
    ...overrides,
  };
}

function seed(cookies: CookieItem[]) {
  useCookieStore.setState({ cookies });
}

function namesFor(url: string): string[] {
  return useCookieStore
    .getState()
    .getCookiesForUrl(url)
    .map((c) => `${c.domain}${c.path}:${c.key}`);
}

describe('useCookieStore.getCookiesForUrl — RFC 6265 matching', () => {
  beforeEach(() => seed([]));

  it('returns a cookie on an exact-host match', () => {
    seed([makeCookie({ domain: 'example.com', key: 'sid' })]);
    expect(namesFor('https://example.com/')).toEqual(['example.com/:sid']);
  });

  it('returns a parent-domain cookie to a subdomain', () => {
    seed([makeCookie({ domain: 'example.com', key: 'sid' })]);
    expect(namesFor('https://api.example.com/')).toEqual(['example.com/:sid']);
  });

  it('does NOT send an example.com cookie across a public-suffix boundary (example.com.evil.com)', () => {
    seed([makeCookie({ domain: 'example.com', key: 'sid' })]);
    expect(namesFor('https://example.com.evil.com/')).toEqual([]);
  });

  it('does NOT send a cookie scoped to a bare public suffix (com) to sites under it', () => {
    seed([makeCookie({ domain: 'com', key: 'leak' })]);
    expect(namesFor('https://example.com/')).toEqual([]);
  });

  it('does NOT send a cookie scoped to a multi-label public suffix (co.uk)', () => {
    seed([makeCookie({ domain: 'co.uk', key: 'leak' })]);
    expect(namesFor('https://example.co.uk/')).toEqual([]);
  });

  it('matches path prefixes at a segment boundary but not /foobar against /foo', () => {
    seed([makeCookie({ domain: 'example.com', key: 'foo', path: '/foo' })]);
    expect(namesFor('https://example.com/foo')).toEqual(['example.com/foo:foo']);
    expect(namesFor('https://example.com/foo/bar')).toEqual(['example.com/foo:foo']);
    expect(namesFor('https://example.com/foobar')).toEqual([]);
  });

  it('withholds a secure-only cookie over http but sends it over https', () => {
    seed([makeCookie({ domain: 'example.com', key: 'sec', secure: true })]);
    expect(namesFor('http://example.com/')).toEqual([]);
    expect(namesFor('https://example.com/')).toEqual(['example.com/:sec']);
  });

  it('still round-trips a host-only localhost cookie (special-use domain)', () => {
    seed([makeCookie({ domain: 'localhost', key: 'dev' })]);
    expect(namesFor('http://localhost/')).toEqual(['localhost/:dev']);
  });

  it('still round-trips a host-only IP cookie to the same IP', () => {
    seed([makeCookie({ domain: '127.0.0.1', key: 'ip' })]);
    expect(namesFor('http://127.0.0.1/')).toEqual(['127.0.0.1/:ip']);
  });

  it('skips expired cookies', () => {
    seed([
      makeCookie({
        domain: 'example.com',
        key: 'old',
        expires: new Date(Date.now() - 1000).toISOString(),
      }),
    ]);
    expect(namesFor('https://example.com/')).toEqual([]);
  });
});

describe('useCookieStore persistence (session cookies, web)', () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 1000).toISOString();
  const persistent = makeCookie({ domain: 'a.test', key: 'keep', value: 'v1', expires: future });
  const session = makeCookie({ domain: 'a.test', key: 'session', value: 'v2' });
  const expired = makeCookie({ domain: 'a.test', key: 'old', value: 'v3', expires: past });

  beforeEach(() => {
    platform.electron = false;
    seed([]);
  });

  const partialize = () => {
    const fn = useCookieStore.persist.getOptions().partialize;
    if (!fn) throw new Error('no partialize');
    return fn(useCookieStore.getState()) as { cookies: CookieItem[] };
  };

  it('desktop persists only unexpired cookies with an expiry (never session cookies)', () => {
    platform.electron = true;
    seed([persistent, session, expired]);
    expect(partialize().cookies.map((c) => c.key)).toEqual(['keep']);
    // The in-memory jar still has the session cookie.
    expect(useCookieStore.getState().cookies).toHaveLength(3);
  });

  it('web persists no cookies (values are session credentials, storage is unencrypted)', () => {
    seed([persistent, session]);
    expect(partialize().cookies).toEqual([]);
    expect(persistableCookies([persistent])).toEqual([]);
  });

  it('v2 -> v3 migration drops stored session cookies (desktop) and every cookie (web)', async () => {
    const migrate = useCookieStore.persist.getOptions().migrate;
    const blob = () => structuredClone({ cookies: [persistent, session] });
    platform.electron = true;
    const desktop = (await migrate?.(blob(), 2)) as { cookies: CookieItem[] };
    expect(desktop.cookies.map((c) => c.key)).toEqual(['keep']);
    platform.electron = false;
    const web = (await migrate?.(blob(), 2)) as { cookies: CookieItem[] };
    expect(web.cookies).toEqual([]);
    // A v1 blob still migrates rather than quarantining on a graph gap.
    platform.electron = true;
    const v1 = (await migrate?.(blob(), 1)) as { cookies: CookieItem[] };
    expect(v1.cookies.map((c) => c.key)).toEqual(['keep']);
  });

  it('purgeExpired keeps the same state object when nothing expired', () => {
    seed([persistent, session]);
    const before = useCookieStore.getState();
    let notified = 0;
    const unsubscribe = useCookieStore.subscribe(() => {
      notified++;
    });
    before.purgeExpired();
    expect(useCookieStore.getState().cookies).toBe(before.cookies);
    expect(notified).toBe(0);
    seed([persistent, expired]);
    useCookieStore.getState().purgeExpired();
    expect(useCookieStore.getState().cookies.map((c) => c.key)).toEqual(['keep']);
    unsubscribe();
  });
});
