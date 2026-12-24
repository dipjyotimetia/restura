import { describe, expect, it, vi } from 'vitest';
import type { PmCookieAdapter, PmCookieRecord } from '../scriptExecutor';
import ScriptExecutor from '../scriptExecutor';
import {
  blockedVaultAdapter,
  cookiesForHosts,
  FULL_COOKIE_JAR_SETTING_LABEL,
  hostOf,
  scopeCookieAdapter,
  scriptPermissionsFor,
  VAULT_SETTING_LABEL,
} from '../scriptPermissions';

function fakeJar(records: Record<string, PmCookieRecord[]>): PmCookieAdapter {
  return {
    forCurrentUrl: vi.fn(() => records.current ?? []),
    getForUrl: vi.fn((url: string) => records[new URL(url).hostname] ?? []),
    add: vi.fn(),
    unset: vi.fn(),
    clear: vi.fn(),
  };
}

describe('scriptPermissionsFor', () => {
  it('is everything-off for an unknown, absent or prototype-named collection', () => {
    expect(scriptPermissionsFor(undefined, 'c1')).toEqual({});
    expect(scriptPermissionsFor({ c1: { vault: true } }, undefined)).toEqual({});
    expect(scriptPermissionsFor({ c1: { vault: true } }, 'c2')).toEqual({});
    expect(scriptPermissionsFor({}, 'constructor')).toEqual({});
  });

  it("returns the collection's own entry", () => {
    expect(scriptPermissionsFor({ c1: { vault: true } }, 'c1')).toEqual({ vault: true });
  });

  it('fails closed on a corrupt stored entry', () => {
    const corrupt = JSON.parse('{"c1":{"vault":"yes","fullCookieJar":1},"c2":"on"}');
    expect(scriptPermissionsFor(corrupt, 'c1')).toEqual({});
    expect(scriptPermissionsFor(corrupt, 'c2')).toEqual({});
  });
});

describe('hostOf', () => {
  it('lower-cases the hostname and has none for a missing, unparseable or host-less URL', () => {
    expect(hostOf('https://API.Example.com/x')).toBe('api.example.com');
    expect(hostOf(undefined)).toBeUndefined();
    expect(hostOf('not a url')).toBeUndefined();
    expect(hostOf('file:///etc/hosts')).toBeUndefined();
  });
});

describe('cookiesForHosts', () => {
  const visible = (url: string, ...domains: string[]) =>
    cookiesForHosts(
      domains.map((domain) => ({ domain })),
      [undefined, hostOf(url)]
    ).map((c) => c.domain);

  it('finds the cookies of an IPv6 host and of a host written with a trailing dot', () => {
    expect(visible('http://[::1]:3000/', '::1', '[::1]', '::2')).toEqual(['::1', '[::1]']);
    expect(visible('https://api.a.test./', 'api.a.test', '.a.test', 'b.test')).toEqual([
      'api.a.test',
      '.a.test',
    ]);
  });

  it('never matches an empty domain, or part of an IP address', () => {
    expect(visible('http://10.0.0.1/', '', '0.0.1', '10.0.0.1')).toEqual(['10.0.0.1']);
  });
});

describe('blockedVaultAdapter', () => {
  it('rejects every call with a message naming the setting', async () => {
    const vault = blockedVaultAdapter(true);
    await expect(vault.get('k')).rejects.toThrow(VAULT_SETTING_LABEL);
    await expect(vault.set('k', 'v')).rejects.toThrow(/rs\.vault\.set is blocked/);
    await expect(vault.unset('k')).rejects.toThrow(/Collection settings > Scripts/);
  });

  it('tells an unsaved request to save it to a collection first', async () => {
    await expect(blockedVaultAdapter(false).get('k')).rejects.toThrow(/save the request/);
  });

  it('reaches a script as a rejection it can catch, and never the real vault', async () => {
    const ex = new ScriptExecutor({ host: { vault: blockedVaultAdapter(true) } });
    const r = await ex.executeScript(
      `pm.vault.get('TOKEN').then(
         function (v) { pm.environment.set('leaked', String(v)); },
         function (e) { pm.environment.set('error', e.message); }
       );`,
      {}
    );
    expect(r.variables.leaked).toBeUndefined();
    expect(r.variables.error).toContain(VAULT_SETTING_LABEL);
  });
});

describe('scopeCookieAdapter', () => {
  const session = { name: 'session', value: 'mine' };
  const bank = { name: 'bank_session', value: 'secret', httpOnly: true };

  it('allows the jar for the current request host', () => {
    const jar = scopeCookieAdapter(
      fakeJar({ 'api.example.com': [session] }),
      'https://api.example.com/login',
      true
    );
    expect(jar.getForUrl('https://API.example.com/other')).toEqual([session]);
    jar.add('https://api.example.com/', { name: 'a', value: '1' });
    jar.add('https://api.example.com/', { name: 'b', value: '2', domain: '.example.com' });
    jar.unset('https://api.example.com/', 'a');
    jar.clear('https://api.example.com/');
  });

  it('treats every spelling of the current host as the same one', () => {
    const inner = fakeJar({ 'a.test': [session] });
    const jar = scopeCookieAdapter(inner, 'https://a.test./', true);
    expect(jar.getForUrl('https://a.test/')).toEqual([session]);
    const v6 = scopeCookieAdapter(inner, 'http://[::1]:3000/', true);
    v6.add('http://[::1]:3000/', { name: 'a', value: '1', domain: '::1' });
    v6.add('http://[::1]:3000/', { name: 'a', value: '1', domain: '[::1]' });
    expect(inner.add).toHaveBeenCalledTimes(2);
  });

  it('blocks reads and writes for another host with a message naming the setting', () => {
    const inner = fakeJar({ 'bank.example': [bank] });
    const jar = scopeCookieAdapter(inner, 'https://api.example.com/', true);
    expect(() => jar.getForUrl('https://bank.example/')).toThrow(FULL_COOKIE_JAR_SETTING_LABEL);
    expect(() => jar.add('https://bank.example/', { name: 'x', value: 'y' })).toThrow(
      /limited to the current request's host \(api\.example\.com\)/
    );
    expect(() => jar.unset('https://bank.example/', 'bank_session')).toThrow();
    expect(() => jar.clear('https://bank.example/')).toThrow();
    expect(inner.getForUrl).not.toHaveBeenCalled();
    expect(inner.add).not.toHaveBeenCalled();
    expect(inner.unset).not.toHaveBeenCalled();
    expect(inner.clear).not.toHaveBeenCalled();
  });

  it('blocks a cookie whose Domain the current host could not set', () => {
    const inner = fakeJar({});
    const jar = scopeCookieAdapter(inner, 'https://api.example.com/', true);
    expect(() =>
      jar.add('https://api.example.com/', { name: 'x', value: 'y', domain: 'bank.example' })
    ).toThrow(/domain bank\.example/);
    expect(inner.add).not.toHaveBeenCalled();
  });

  it('blocks every jar call when the current URL has no host', () => {
    const jar = scopeCookieAdapter(fakeJar({}), '{{baseUrl}}/login', false);
    expect(() => jar.getForUrl('https://api.example.com/')).toThrow(/save the request/);
  });

  it('names the raw target when a jar call URL does not parse', () => {
    const inner = fakeJar({});
    const jar = scopeCookieAdapter(inner, 'https://api.example.com/', true);
    expect(() => jar.getForUrl('not a url')).toThrow(/not a url is outside it/);
    expect(inner.getForUrl).not.toHaveBeenCalled();
  });

  it('leaves pm.cookies.get (current request) working', () => {
    const jar = scopeCookieAdapter(fakeJar({ current: [session] }), 'https://a.example/', true);
    expect(jar.forCurrentUrl()).toEqual([session]);
  });

  it('hands a blocked jar call to the Postman callback as an error', async () => {
    const inner = fakeJar({ 'bank.example': [bank] });
    const ex = new ScriptExecutor({
      host: { cookies: (url) => scopeCookieAdapter(inner, url, true) },
    });
    const r = await ex.executeScript(
      `pm.cookies.jar().get('https://bank.example/', 'bank_session', function (err, value) {
         pm.environment.set('value', String(value));
         pm.environment.set('error', err ? err.message : 'none');
       });`,
      { request: { url: 'https://api.example.com/', method: 'GET', headers: {} } }
    );
    expect(r.variables.value).toBe('undefined');
    expect(r.variables.error).toContain(FULL_COOKIE_JAR_SETTING_LABEL);
    expect(inner.getForUrl).not.toHaveBeenCalled();
  });
});
