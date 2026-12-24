import { selectCertForUrl } from '@shared/protocol/cert-matcher';
import { isManualProxyType } from '@shared/types/security';
import { getEffectiveProxy } from '@/features/http/lib/proxyHelper';
import type { DesktopTransportConfig } from '@/lib/shared/transport';
import type { AppSettings, RequestSettings } from '@/types';

/** The IPC schema's caps on a proxy bypass list (same as the execution-policy mirror). */
const MAX_BYPASS_ENTRY_LEN = 253;
const MAX_BYPASS_ENTRIES = 100;

/**
 * Assemble the desktop-only transport config from per-request settings,
 * falling back to global settings. Proxy precedence follows
 * `getEffectiveProxy` (per-request overrides global); the proxy travels with
 * its bypass list, which main applies to the URL and to every redirect hop. Cert / verifySsl / TLS
 * knobs prefer the per-request value and fall back to the global one.
 *
 * Returns undefined when nothing desktop-specific applies, so the web path
 * stays a pure no-op.
 *
 * Exported for unit testing — this is the precedence logic (per-request >
 * per-domain match > global) that the type system can't verify end-to-end.
 */
export function buildDesktopTransportConfig(
  effectiveSettings: RequestSettings,
  globalSettings: AppSettings,
  resolvedUrl: string
): DesktopTransportConfig | undefined {
  const out: DesktopTransportConfig = {};

  const proxy = getEffectiveProxy(effectiveSettings, globalSettings.proxy);
  // Trimmed like the execution-policy mirror, so a stray space in Settings
  // neither yields a blank-host proxy nor misses a bypass match.
  const proxyHost = proxy?.host?.trim();
  const bypassList = proxy?.bypassList
    ?.map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= MAX_BYPASS_ENTRY_LEN)
    .slice(0, MAX_BYPASS_ENTRIES);
  // Sent even when this URL's host is bypassed: a redirect can leave for a
  // host that is not, so main evaluates the bypass list on every hop.
  // An automatic proxy is main's to look up from the global settings it holds.
  if (proxy?.enabled && isManualProxyType(proxy.type) && proxyHost) {
    out.proxy = {
      ...proxy,
      host: proxyHost,
      ...(bypassList !== undefined ? { bypassList } : {}),
    };
  }

  const verifySsl = effectiveSettings.verifySsl ?? globalSettings.verifySsl;
  if (verifySsl !== undefined) out.verifySsl = verifySsl;

  // Cert precedence: explicit per-request override > per-domain match >
  // global cert. The per-domain lists are matched most-specific-first.
  const matchedClientCert = selectCertForUrl(resolvedUrl, globalSettings.clientCertificates);
  const clientCert =
    effectiveSettings.clientCert ?? matchedClientCert?.cert ?? globalSettings.clientCert;
  if (clientCert) out.clientCert = clientCert;

  const matchedCaCert = selectCertForUrl(resolvedUrl, globalSettings.caCertificates);
  const caCert =
    effectiveSettings.caCert ??
    (matchedCaCert ? { pem: matchedCaCert.pem } : undefined) ??
    globalSettings.caCert;
  if (caCert) out.caCert = caCert;

  const serverCipherOrder = effectiveSettings.serverCipherOrder ?? globalSettings.serverCipherOrder;
  if (serverCipherOrder !== undefined) out.serverCipherOrder = serverCipherOrder;

  const minTlsVersion = effectiveSettings.minTlsVersion ?? globalSettings.minTlsVersion;
  if (minTlsVersion !== undefined) out.minTlsVersion = minTlsVersion;

  const cipherSuites = effectiveSettings.cipherSuites ?? globalSettings.cipherSuites;
  if (cipherSuites !== undefined) out.cipherSuites = cipherSuites;

  // Per-request only (no workspace default). 'auto' is the handler default, so
  // it isn't sent — keeps the IPC payload identical for untouched requests.
  if (effectiveSettings.httpVersion && effectiveSettings.httpVersion !== 'auto') {
    out.httpVersion = effectiveSettings.httpVersion;
  }

  if (globalSettings.maxResponseMb !== undefined) out.maxResponseMb = globalSettings.maxResponseMb;

  return Object.keys(out).length > 0 ? out : undefined;
}
