import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthConfig, RequestSettings } from '@/types';
import type { CookieItem } from '../cookieJar';
import { buildRedirectPolicy, redirectCookies } from '../redirectPolicy';

const policy = (settings: Partial<RequestSettings>) =>
  buildRedirectPolicy(settings as RequestSettings, undefined);

it('sends only the redirect settings that were chosen', () => {
  expect(policy({})).toEqual({});
  expect(
    policy({
      followOriginalMethod: true,
      followAuthHeader: false,
      stripReferer: true,
      followRedirects: true,
      maxRedirects: 3,
    })
  ).toEqual({
    followOriginalMethod: true,
    followAuthHeader: false,
    stripReferer: true,
    maxRedirects: 3,
  });
});

it('follows nothing when redirects are off, whatever the maximum', () => {
  expect(policy({ followRedirects: false, maxRedirects: 3 })).toEqual({ maxRedirects: 0 });
});

it('names the auth header to drop when the origin changes', () => {
  const auth: AuthConfig = {
    type: 'api-key',
    apiKey: { key: 'X-Api-Key', value: 'v', in: 'header' },
  };
  expect(buildRedirectPolicy({} as RequestSettings, auth).stripOnOriginChange).toEqual([
    'X-Api-Key',
  ]);
});

describe('redirectCookies', () => {
  const cookie = (key: string, domain: string): CookieItem => ({
    id: key,
    key,
    value: key,
    domain,
    path: '/',
    secure: false,
    httpOnly: false,
    hostOnly: true,
  });
  const here = cookie('here', 'a.test');
  const jar = [here, cookie('there', 'b.test')];
  const cookies = (policyOf = {}, headers = {}, of = jar) =>
    redirectCookies(policyOf, headers, of, of.length ? [here] : [], 'https://a.test/');
  const names = (result: ReturnType<typeof cookies>) => result.storedCookies?.map((c) => c.name);
  afterEach(() => vi.unstubAllGlobals());

  it('gives the web proxy the cookies of this site only', () => {
    expect(names(cookies())).toEqual(['here']);
  });

  it('gives the desktop app the whole jar', () => {
    vi.stubGlobal('electron', { isElectron: true });
    expect(names(cookies())).toEqual(['here', 'there']);
  });

  it('tells jar cookies from those the user wrote', () => {
    expect(cookies({}, { cookie: 'mine=1' }).storedCookieNames).toEqual(['here']);
    expect(cookies({}, { Cookie: 'here=mine' }).storedCookieNames).toEqual([]);
  });

  it('sends nothing without a jar or without redirects', () => {
    expect(cookies({}, {}, [])).toEqual({});
    expect(cookies({ maxRedirects: 0 })).toEqual({});
  });
});
