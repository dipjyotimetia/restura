import { isManualProxyType } from '@shared/types/security';
import type { ProxyConfig, RequestSettings } from '@/types';

/**
 * Get effective proxy configuration (request-specific or global)
 */
export function getEffectiveProxy(
  requestSettings?: RequestSettings,
  globalProxy?: ProxyConfig
): ProxyConfig | undefined {
  // Request-specific proxy takes precedence
  if (requestSettings?.proxy) {
    return requestSettings.proxy;
  }

  // Fall back to global proxy
  return globalProxy;
}

/**
 * The proxy a per-request override starts from. An override names one proxy, so
 * an automatic global one leaves the address for the user to fill in.
 */
export function proxyOverrideSeed(globalProxy: ProxyConfig): ProxyConfig {
  if (globalProxy.type === 'none' || isManualProxyType(globalProxy.type)) return { ...globalProxy };
  const { pacUrl: _pacUrl, ...rest } = globalProxy;
  return { ...rest, type: 'http', host: '' };
}

/** One line that says which proxy is in use. */
export function describeProxy(proxy: ProxyConfig): string {
  if (!proxy.enabled) return 'Disabled';
  if (proxy.type === 'system') return 'System setting';
  if (proxy.type === 'pac') return `PAC ${proxy.pacUrl ?? ''}`.trim();
  return `${proxy.type}://${proxy.host}:${proxy.port}`;
}
