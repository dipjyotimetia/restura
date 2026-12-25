import { describe, expect, it } from 'vitest';
import { applyChainCookies, RedirectCookieChain, type StoredCookie } from './redirect-cookies';
import { followRedirects } from './redirect-follower';
import type { FetcherRequest, FetcherResponse } from './types';

describe('applyChainCookies', () => {
  it('replaces a repeated outgoing name once with the chain value', () => {
    expect(applyChainCookies('a=1; b=2; a=3', [{ name: 'a', value: 'new' }], new Set())).toBe(
      'a=new; b=2'
    );
  });

  it('drops deleted names, keeps others and appends chain-only cookies', () => {
    expect(
      applyChainCookies(
        'gone=1; keep=2;;',
        [
          { name: 'x', value: 'long-path' },
          { name: 'x', value: 'short-path' },
        ],
        new Set(['gone'])
      )
    ).toBe('keep=2; x=long-path');
  });

  it('builds a header from chain cookies alone', () => {
    expect(applyChainCookies(undefined, [{ name: 'a', value: '1' }], new Set())).toBe('a=1');
  });
});

describe('RedirectCookieChain', () => {
  const now = Date.UTC(2030, 0, 1);

  it('skips unresolvable fields but still records the hop', () => {
    const chain = new RedirectCookieChain();
    chain.record('https://a.test/', ['novalue', 'a=1; Domain=evil.test'], now);
    expect(chain.hops).toEqual([
      { url: 'https://a.test/', setCookies: ['novalue', 'a=1; Domain=evil.test'] },
    ]);
    expect(chain.matching('https://a.test/', now)).toEqual([]);
    expect(chain.responses).toBe(1);
  });

  it('keeps same-name cookies with different paths or domains apart, longest path first', () => {
    const chain = new RedirectCookieChain();
    chain.record(
      'https://www.a.test/app/page',
      ['a=root; Path=/', 'a=app; Path=/app', 'a=dom; Domain=a.test; Path=/'],
      now
    );
    chain.record('https://www.a.test/app/next', ['a=app2; Path=/app'], now);
    expect(chain.matching('https://www.a.test/app/x', now).map((c) => c.value)).toEqual([
      'app2',
      'root',
      'dom',
    ]);
    expect(chain.lastUrl).toBe('https://www.a.test/app/next');
  });

  it('reports a deleted cookie for matching URLs only, and forgets it when re-set', () => {
    const chain = new RedirectCookieChain();
    expect(chain.deletedNames('https://a.test/')).toEqual(new Set());
    chain.record('https://a.test/', ['s=1', 's=; Max-Age=0'], now);
    expect(chain.deletedNames('https://a.test/x')).toEqual(new Set(['s']));
    expect(chain.deletedNames('https://other.test/')).toEqual(new Set());
    expect(chain.deletedNames('not a url')).toEqual(new Set());
    expect(chain.matching('https://a.test/', now)).toEqual([]);
    chain.record('https://a.test/', ['s=2'], now);
    expect(chain.deletedNames('https://a.test/')).toEqual(new Set());
    expect(chain.matching('not a url', now)).toEqual([]);
  });
});

describe('stored cookies on a redirect chain', () => {
  const stored = (over: Partial<StoredCookie>): StoredCookie => ({
    name: 'c',
    value: '1',
    domain: 'a.test',
    hostOnly: true,
    path: '/',
    secure: false,
    ...over,
  });

  /** Follow `route` (URL to its Location) and return the Cookie header of every hop. */
  async function cookiesSent(
    route: Record<string, string | { to: string; setCookie: string }>,
    start: string,
    cookie: string | undefined,
    chain: RedirectCookieChain
  ): Promise<Array<string | null>> {
    const sent: Array<string | null> = [];
    const fetcher = async (req: FetcherRequest): Promise<FetcherResponse> => {
      const headers = new Headers(req.headers);
      sent.push(headers.get('cookie'));
      const step = route[req.url];
      const answer = new Headers();
      if (typeof step === 'string') answer.set('location', step);
      else if (step) {
        answer.set('location', step.to);
        answer.append('set-cookie', step.setCookie);
      }
      return new Response(null, {
        status: step ? 302 : 200,
        headers: answer,
      }) as unknown as FetcherResponse;
    };
    await followRedirects(
      {
        url: start,
        method: 'GET',
        headers: cookie ? { Cookie: cookie } : {},
        body: undefined,
        signal: new AbortController().signal,
      },
      fetcher,
      { allowLocalhost: true, cookieChain: chain }
    );
    return sent;
  }

  it('sends the cookies of the target path, not those of the path that redirected', async () => {
    const jar = [stored({ name: 'r', path: '/r' }), stored({ name: 'app', path: '/app' })];
    const sent = await cookiesSent(
      { 'http://a.test/r/302': '/app/x' },
      'http://a.test/r/302',
      'r=1',
      new RedirectCookieChain(jar, ['r'])
    );
    expect(sent).toEqual(['r=1', 'app=1']);
  });

  it('sends another host its own cookies, and never the user’s Cookie header', async () => {
    const jar = [stored({ name: 'sess' }), stored({ name: 'idp', domain: 'idp.test' })];
    const sent = await cookiesSent(
      { 'http://a.test/': 'http://idp.test/login', 'http://idp.test/login': 'http://a.test/back' },
      'http://a.test/',
      'mine=x; sess=1',
      new RedirectCookieChain(jar, ['sess'])
    );
    expect(sent).toEqual(['mine=x; sess=1', 'idp=1', 'sess=1']);
  });

  it('adds Secure cookies once http is upgraded to https on the same host', async () => {
    const sent = await cookiesSent(
      { 'http://a.test/': 'https://a.test/' },
      'http://a.test/',
      undefined,
      new RedirectCookieChain([stored({ name: 'sid', secure: true })])
    );
    expect(sent).toEqual([null, 'sid=1']);
  });

  it('keeps what the user wrote on the same origin, and a value set on the way wins', async () => {
    const sent = await cookiesSent(
      { 'http://a.test/1': { to: '/2', setCookie: 'sess=new; Path=/' } },
      'http://a.test/1',
      'mine=x; sess=old',
      new RedirectCookieChain([stored({ name: 'sess', value: 'old' })], ['sess'])
    );
    expect(sent).toEqual(['mine=x; sess=old', 'mine=x; sess=new']);
  });

  it('does not carry a cookie set on the way past its own path', async () => {
    const sent = await cookiesSent(
      {
        'http://a.test/1': { to: '/deep/2', setCookie: 'd=1; Path=/deep' },
        'http://a.test/deep/2': '/3',
      },
      'http://a.test/1',
      undefined,
      new RedirectCookieChain()
    );
    expect(sent).toEqual([null, 'd=1', null]);
  });
});
