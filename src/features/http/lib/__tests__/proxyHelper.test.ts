import { describe, expect, it } from 'vitest';
import type { ProxyConfig } from '@/types';
import { describeProxy, proxyOverrideSeed } from '../proxyHelper';

const proxy = (over: Partial<ProxyConfig> = {}): ProxyConfig => ({
  enabled: true,
  type: 'http',
  host: 'p.corp',
  port: 8080,
  ...over,
});

describe('proxyOverrideSeed', () => {
  it('copies a named proxy, and asks for a name in place of an automatic one', () => {
    expect(proxyOverrideSeed(proxy())).toEqual(proxy());
    expect(proxyOverrideSeed(proxy({ type: 'none' }))).toEqual(proxy({ type: 'none' }));
    const seed = proxyOverrideSeed(proxy({ type: 'pac', pacUrl: 'http://wpad/' }));
    expect(seed).toEqual(proxy({ host: '' }));
  });
});

describe('describeProxy', () => {
  it.each([
    [proxy({ enabled: false }), 'Disabled'],
    [proxy({ type: 'system' }), 'System setting'],
    [proxy({ type: 'pac', pacUrl: 'http://wpad/p.pac' }), 'PAC http://wpad/p.pac'],
    [proxy({ type: 'pac' }), 'PAC'],
    [proxy(), 'http://p.corp:8080'],
  ])('%j is %s', (config, text) => {
    expect(describeProxy(config)).toBe(text);
  });
});
