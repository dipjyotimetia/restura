import { beforeEach, describe, expect, it } from 'vitest';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import { makeCookieAdapter } from '../pmCookieAdapter.renderer';

const jar = () => useCookieStore.getState().cookies;

beforeEach(() => useCookieStore.setState({ cookies: [] }));

describe('pm.cookies adapter over the cookie store', () => {
  it('stores a cookie for the directory of the URL, as a response without Path would', () => {
    const cookies = makeCookieAdapter('https://a.test/api/login');
    cookies.add('https://a.test/api/login', { name: 'sid', value: '1' });
    expect(jar()[0]).toMatchObject({ domain: 'a.test', path: '/api', secure: true });
    expect(cookies.getForUrl('https://a.test/api/me').map((c) => c.value)).toEqual(['1']);
    expect(cookies.forCurrentUrl()).toHaveLength(1);
  });

  it('round-trips on an IPv6 host', () => {
    const cookies = makeCookieAdapter(undefined);
    cookies.add('http://[::1]:3000/', { name: 'sid', value: '1', expires: '2099-01-01' });
    expect(cookies.getForUrl('http://[::1]:3000/')[0]).toMatchObject({ expires: '2099-01-01' });
    expect(cookies.forCurrentUrl()).toEqual([]);
  });

  it('replaces, removes and clears; an edited cookie never shares an id with a new one', () => {
    const cookies = makeCookieAdapter(undefined);
    const url = 'http://a.test/';
    cookies.add(url, { name: 'sid', value: '1' });
    cookies.add(url, { name: 'sid', value: '2', domain: '.a.test' });
    expect(jar().map((c) => c.value)).toEqual(['2']);
    // Moved to another path in the Cookies dialog, then set again by the script.
    const edited = jar()[0];
    if (!edited) throw new Error('no cookie');
    useCookieStore.getState().addCookie({ ...edited, path: '/admin' });
    cookies.add(url, { name: 'sid', value: '3' });
    expect(new Set(jar().map((c) => c.id)).size).toBe(2);
    cookies.unset(url, 'sid');
    expect(jar().map((c) => c.path)).toEqual(['/admin']);
    cookies.clear('http://a.test/admin');
    expect(jar()).toEqual([]);
  });

  it('ignores an address it cannot read', () => {
    const cookies = makeCookieAdapter('nope');
    expect(cookies.forCurrentUrl()).toEqual([]);
    cookies.add('nope', { name: 'sid', value: '1' });
    expect(jar()[0]).toMatchObject({ domain: '', path: '/' });
  });
});
