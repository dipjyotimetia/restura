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
