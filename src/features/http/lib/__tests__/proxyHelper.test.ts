import { describe, expect, it } from 'vitest';
import type { ProxyConfig } from '@/types';
import { proxyOverrideSeed } from '../proxyHelper';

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
