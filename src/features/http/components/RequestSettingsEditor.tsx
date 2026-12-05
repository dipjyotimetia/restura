'use client';

import { ChevronDown } from 'lucide-react';
import { useId, useState } from 'react';
import { DesktopOnlyBadge } from '@/components/shared/DesktopOnlyBadge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { resolveEffectiveSettings } from '@/features/http/lib/effectiveSettings';
import type { RequestSettingsPatch } from '@/features/http/lib/settingsPatch';
import { CAPABILITIES, isCapableHere } from '@/lib/shared/capabilities';
import { isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import type {
  GlobalSettings,
  HttpVersionPreference,
  MinTlsVersion,
  RequestSettings,
  RequestSettingsOverride,
} from '@/types';
import { CertificateOverride } from './CertificateOverride';

const HTTP_VERSION_OPTIONS: ReadonlyArray<{ value: HttpVersionPreference; label: string }> = [
  { value: 'auto', label: 'Auto (negotiate via ALPN)' },
  { value: 'http1.1', label: 'HTTP/1.1 only' },
  { value: 'http2', label: 'HTTP/2 only' },
  { value: 'h2c-prior-knowledge', label: 'HTTP/2 cleartext (h2c, prior knowledge)' },
];

interface RequestSettingsEditorProps {
  settings: RequestSettingsOverride | undefined;
  globalSettings: GlobalSettings;
  onSettingsChange: (updates: RequestSettingsPatch) => void;
  onToggleOverride: (enabled: boolean) => void;
  onProxyOverrideChange: (useOverride: boolean) => void;
}

export default function RequestSettingsEditor({
  settings,
  globalSettings,
  onSettingsChange,
  onToggleOverride,
  onProxyOverrideChange,
}: RequestSettingsEditorProps) {
  const uid = useId();
  const [tlsAdvancedOpen, setTlsAdvancedOpen] = useState(false);
  // HTTP version control follows the capability matrix (ADR-0012): today it is
  // desktop-only — the web Worker's runtime owns protocol negotiation, so web
  // always shows (and sends) `auto`.
  const httpVersionCapable = isCapableHere('http.version', isElectron());

  // Shares the executor's fold so the controls below display exactly the
  // effective settings that will reach the wire (no per-request override → the
  // global defaults), and enabling override seeds the identical object.
  const getEffectiveSettings = (): RequestSettings =>
    resolveEffectiveSettings(settings, globalSettings);

  // Per-request proxy credentials. Stored inline (a plain string SecretValue);
  // the desktop proxy connector resolves them at the wire. Reading a handle-
  // shaped SecretValue back into the field isn't supported here — per-request
  // proxy auth is always typed inline.
  const proxyAuth = settings?.proxy?.auth;
  const proxyAuthUsername = typeof proxyAuth?.username === 'string' ? proxyAuth.username : '';
  const proxyAuthPassword = typeof proxyAuth?.password === 'string' ? proxyAuth.password : '';

  const updateProxyAuth = (patch: { username?: string; password?: string }) => {
    if (!settings?.proxy) return;
    const username = patch.username ?? proxyAuthUsername;
    // Preserve the existing password value verbatim when the patch doesn't
    // touch it — it may be a SecretRef handle the field can't display, and
    // reading it back as '' would clobber the handle on an unrelated username
    // edit. Only an explicit password patch replaces it.
    const password = patch.password !== undefined ? patch.password : (proxyAuth?.password ?? '');
    // Drop the auth key only when there's truly nothing to keep — an empty
    // username AND an empty/absent password (a handle is never "empty").
    const passwordEmpty = typeof password === 'string' ? password === '' : false;
    if (!username && passwordEmpty) {
      const { auth: _omit, ...restProxy } = settings.proxy;
      void _omit;
      onSettingsChange({ proxy: restProxy });
    } else {
      onSettingsChange({ proxy: { ...settings.proxy, auth: { username, password } } });
    }
  };

  const handleCaOverrideToggle = (enabled: boolean) => {
    onSettingsChange(
      enabled ? { caCert: { pem: settings?.caCert?.pem ?? '' } } : { caCert: undefined }
    );
  };

  const handleCertOverrideToggle = (enabled: boolean) => {
    if (!enabled) {
      onSettingsChange({ clientCert: undefined });
    } else {
      onSettingsChange({ clientCert: { format: settings?.clientCert?.format ?? 'pfx' } });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4 rounded-sp-panel border border-sp-line bg-sp-surface-lo/60 px-4 py-3">
        <div className="space-y-0.5">
          <Label htmlFor={`${uid}-override-global-settings`} className="text-base font-medium">
            Override global settings
          </Label>
          <p className="text-sm text-muted-foreground">
            {settings
              ? 'This request uses custom settings below.'
              : 'Currently following the workspace defaults.'}
          </p>
        </div>
        <Switch
          id={`${uid}-override-global-settings`}
          checked={!!settings}
          onCheckedChange={onToggleOverride}
          aria-label="Toggle settings override"
        />
      </div>

      {settings ? (
        <>
          <section className="space-y-4">
            <h3 className="sp-label">Request</h3>

            {/* Timeout */}
            <div className="space-y-2">
              <Label htmlFor={`${uid}-timeout`}>Request timeout</Label>
              <div className="flex items-center gap-2">
                <Input
                  id={`${uid}-timeout`}
                  type="number"
                  value={getEffectiveSettings().timeout}
                  onChange={(e) =>
                    onSettingsChange({ timeout: parseInt(e.target.value, 10) || 30000 })
                  }
                  min={1000}
                  max={600000}
                  step={1000}
                  className="w-40 bg-background border-border"
                />
                <span className="text-xs text-muted-foreground">
                  ms · ~{(getEffectiveSettings().timeout / 1000).toFixed(0)}s
                </span>
              </div>
            </div>

            {/* Follow Redirects */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor={`${uid}-follow-redirects`}>Follow redirects</Label>
                <p className="text-sm text-muted-foreground">
                  Automatically follow HTTP 3xx redirects
                </p>
              </div>
              <Switch
                id={`${uid}-follow-redirects`}
                checked={getEffectiveSettings().followRedirects}
                onCheckedChange={(followRedirects) => onSettingsChange({ followRedirects })}
                aria-label="Toggle follow redirects"
              />
            </div>

            {getEffectiveSettings().followRedirects && (
              <div className="space-y-4 pl-4 border-l-2 border-sp-line">
                <div className="space-y-2">
                  <Label htmlFor={`${uid}-maxRedirects`}>Max redirects</Label>
                  <Input
                    id={`${uid}-maxRedirects`}
                    type="number"
                    value={getEffectiveSettings().maxRedirects}
                    onChange={(e) =>
                      onSettingsChange({ maxRedirects: parseInt(e.target.value, 10) || 10 })
                    }
                    min={1}
                    max={50}
                    className="w-28 bg-background border-border"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label htmlFor={`${uid}-follow-original-http-method`}>
                      Follow original HTTP method
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      RFC-compliant: don&apos;t downgrade 301 / 302 to GET.
                    </p>
                  </div>
                  <Switch
                    id={`${uid}-follow-original-http-method`}
                    checked={getEffectiveSettings().followOriginalMethod === true}
                    onCheckedChange={(followOriginalMethod) =>
                      onSettingsChange({ followOriginalMethod })
                    }
                    aria-label="Toggle follow original method on redirect"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label htmlFor={`${uid}-follow-authorization-header`}>
                      Follow Authorization header
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      Keep Authorization on cross-origin redirects. Default off.
                    </p>
                  </div>
                  <Switch
                    id={`${uid}-follow-authorization-header`}
                    checked={getEffectiveSettings().followAuthHeader === true}
                    onCheckedChange={(followAuthHeader) => onSettingsChange({ followAuthHeader })}
                    aria-label="Toggle follow Authorization across hostnames"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label htmlFor={`${uid}-remove-referer-on-redirect`}>
                      Remove Referer on redirect
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      Strip the Referer header on every hop.
                    </p>
                  </div>
                  <Switch
                    id={`${uid}-remove-referer-on-redirect`}
                    checked={getEffectiveSettings().stripReferer === true}
                    onCheckedChange={(stripReferer) => onSettingsChange({ stripReferer })}
                    aria-label="Toggle strip Referer on redirect"
                  />
                </div>
              </div>
            )}

            {/* HTTP version (#864) — desktop-only; web is pinned to Auto */}
            <div className="space-y-2">
              <div className="flex items-center">
                <Label htmlFor={`${uid}-httpVersion`}>HTTP version</Label>
                {!httpVersionCapable && (
                  <DesktopOnlyBadge title={CAPABILITIES['http.version'].notes ?? ''} />
                )}
              </div>
              <Select
                value={httpVersionCapable ? (getEffectiveSettings().httpVersion ?? 'auto') : 'auto'}
                disabled={!httpVersionCapable}
                onValueChange={(value) => {
                  if (value === 'auto') {
                    onSettingsChange({ httpVersion: undefined });
                  } else {
                    onSettingsChange({ httpVersion: value as HttpVersionPreference });
                  }
                }}
              >
                <SelectTrigger
                  id={`${uid}-httpVersion`}
                  aria-label="HTTP version"
                  className="w-80 bg-background border-border"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {HTTP_VERSION_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {httpVersionCapable
                  ? 'The protocol actually used is shown as the HTTP stat on the response.'
                  : 'The web runtime negotiates the protocol — open the desktop app to force HTTP/1.1, HTTP/2 or h2c.'}
              </p>
            </div>

            {/* Encode URL automatically — standalone (default ON) */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor={`${uid}-encode-url-automatically`}>Encode URL automatically</Label>
                <p className="text-sm text-muted-foreground">
                  Percent-encode path &amp; query. Disable when the upstream rejects encoded special
                  chars.
                </p>
              </div>
              <Switch
                id={`${uid}-encode-url-automatically`}
                checked={getEffectiveSettings().encodeUrlAutomatically !== false}
                onCheckedChange={(encodeUrlAutomatically) =>
                  onSettingsChange({ encodeUrlAutomatically })
                }
                aria-label="Toggle automatic URL encoding"
              />
            </div>
          </section>

          <div className="h-px bg-sp-line" />

          <section className="space-y-4">
            <h3 className="sp-label">Security</h3>

            {/* SSL Verification */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <div className="flex items-center">
                  <Label htmlFor={`${uid}-verify-ssl-certificates`}>Verify SSL certificates</Label>
                  <DesktopOnlyBadge title="Browsers always validate TLS — this toggle has no effect in the web client. The Electron desktop app honours it for self-signed / dev certificates." />
                </div>
                <p className="text-sm text-muted-foreground">Validate SSL/TLS certificates</p>
              </div>
              <Switch
                id={`${uid}-verify-ssl-certificates`}
                checked={getEffectiveSettings().verifySsl}
                onCheckedChange={(verifySsl) => onSettingsChange({ verifySsl })}
                aria-label="Toggle SSL verification"
              />
            </div>

            {/* Server cipher order (desktop-only) */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <div className="flex items-center">
                  <Label htmlFor={`${uid}-use-server-cipher-suite-order`}>
                    Use server cipher suite order
                  </Label>
                  <DesktopOnlyBadge title="Browsers/Workers can't influence TLS handshake parameters from JS. Desktop only." />
                </div>
                <p className="text-sm text-muted-foreground">
                  Honour the server&apos;s cipher preference order during handshake.
                </p>
              </div>
              <Switch
                id={`${uid}-use-server-cipher-suite-order`}
                checked={getEffectiveSettings().serverCipherOrder === true}
                onCheckedChange={(serverCipherOrder) => onSettingsChange({ serverCipherOrder })}
                aria-label="Toggle server cipher order"
              />
            </div>

            {/* Advanced TLS disclosure */}
            <button
              type="button"
              onClick={() => setTlsAdvancedOpen((v) => !v)}
              aria-expanded={tlsAdvancedOpen}
              className="flex items-center gap-1.5 text-sp-12 text-sp-muted hover:text-sp-text transition-colors"
            >
              <ChevronDown
                size={14}
                className={cn('transition-transform', tlsAdvancedOpen && 'rotate-180')}
              />
              <span>TLS advanced</span>
            </button>

            {tlsAdvancedOpen && (
              <div className="space-y-4 pl-4 border-l-2 border-sp-line">
                <div className="space-y-2">
                  <div className="flex items-center">
                    <Label htmlFor={`${uid}-minTlsVersion`}>Minimum TLS version</Label>
                    <DesktopOnlyBadge title="Web client uses the runtime's TLS floor. Desktop only." />
                  </div>
                  <Select
                    value={getEffectiveSettings().minTlsVersion ?? 'default'}
                    onValueChange={(value) => {
                      if (value === 'default') {
                        onSettingsChange({ minTlsVersion: undefined });
                      } else {
                        onSettingsChange({ minTlsVersion: value as MinTlsVersion });
                      }
                    }}
                  >
                    <SelectTrigger
                      id={`${uid}-minTlsVersion`}
                      className="w-56 bg-background border-border"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">Default (use Node default)</SelectItem>
                      <SelectItem value="TLSv1">TLSv1.0</SelectItem>
                      <SelectItem value="TLSv1.1">TLSv1.1</SelectItem>
                      <SelectItem value="TLSv1.2">TLSv1.2</SelectItem>
                      <SelectItem value="TLSv1.3">TLSv1.3</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Reject handshakes below this protocol version.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center">
                    <Label htmlFor={`${uid}-cipherSuites`}>Cipher suites</Label>
                    <DesktopOnlyBadge title="Cipher suite control requires direct TLS handshake control. Desktop only." />
                  </div>
                  <Input
                    id={`${uid}-cipherSuites`}
                    value={getEffectiveSettings().cipherSuites ?? ''}
                    onChange={(e) => onSettingsChange({ cipherSuites: e.target.value })}
                    placeholder="ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384"
                    className="font-mono bg-background border-border"
                  />
                  <p className="text-xs text-muted-foreground">
                    OpenSSL-format colon-separated list. Leave blank for default.
                  </p>
                </div>
              </div>
            )}
          </section>

          <div className="h-px bg-sp-line" />

          <section className="space-y-4">
            <h3 className="sp-label">Network</h3>

            {/* Disable cookie jar */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor={`${uid}-disable-cookie-jar`}>Disable cookie jar</Label>
                <p className="text-sm text-muted-foreground">
                  Skip the shared cookie store for this request — no Cookie header is added and
                  Set-Cookie responses are not stored.
                </p>
              </div>
              <Switch
                id={`${uid}-disable-cookie-jar`}
                checked={getEffectiveSettings().disableCookieJar === true}
                onCheckedChange={(disableCookieJar) => onSettingsChange({ disableCookieJar })}
                aria-label="Toggle disable cookie jar"
              />
            </div>

            {/* Proxy Override */}
            <div className="space-y-4 rounded-lg border border-border p-4 bg-background">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <div className="flex items-center">
                    <Label
                      htmlFor={`${uid}-custom-proxy-for-this-request`}
                      className="text-base font-medium"
                    >
                      Custom proxy for this request
                    </Label>
                    {!isCapableHere('http.proxy.perRequest', isElectron()) && (
                      <DesktopOnlyBadge title={CAPABILITIES['http.proxy.perRequest'].notes ?? ''} />
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">Override global proxy settings</p>
                </div>
                <Switch
                  id={`${uid}-custom-proxy-for-this-request`}
                  checked={!!settings?.proxy}
                  onCheckedChange={onProxyOverrideChange}
                  aria-label="Toggle custom proxy"
                />
              </div>

              {settings?.proxy && (
                <div className="space-y-4 mt-4">
                  <div className="flex items-center justify-between">
                    <Label htmlFor={`${uid}-enable-proxy`}>Enable proxy</Label>
                    <Switch
                      id={`${uid}-enable-proxy`}
                      checked={settings.proxy.enabled}
                      onCheckedChange={(enabled) =>
                        onSettingsChange({
                          proxy: { ...settings.proxy!, enabled },
                        })
                      }
                      aria-label="Enable proxy"
                    />
                  </div>

                  {settings.proxy.enabled && (
                    <>
                      <div className="grid grid-cols-3 gap-4">
                        <div className="col-span-2 space-y-2">
                          <Label htmlFor={`${uid}-proxyHost`}>Proxy host</Label>
                          <Input
                            id={`${uid}-proxyHost`}
                            value={settings.proxy.host}
                            onChange={(e) =>
                              onSettingsChange({
                                proxy: { ...settings.proxy!, host: e.target.value },
                              })
                            }
                            placeholder="proxy.example.com"
                            className="bg-background border-border"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor={`${uid}-proxyPort`}>Port</Label>
                          <Input
                            id={`${uid}-proxyPort`}
                            type="number"
                            value={settings.proxy.port}
                            onChange={(e) =>
                              onSettingsChange({
                                proxy: {
                                  ...settings.proxy!,
                                  port: parseInt(e.target.value, 10) || 8080,
                                },
                              })
                            }
                            placeholder="8080"
                            min={1}
                            max={65535}
                            className="bg-background border-border"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label htmlFor={`${uid}-proxyUser`}>Username</Label>
                          <Input
                            id={`${uid}-proxyUser`}
                            value={proxyAuthUsername}
                            onChange={(e) => updateProxyAuth({ username: e.target.value })}
                            placeholder="optional"
                            autoComplete="off"
                            className="bg-background border-border"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor={`${uid}-proxyPass`}>Password</Label>
                          <Input
                            id={`${uid}-proxyPass`}
                            type="password"
                            value={proxyAuthPassword}
                            onChange={(e) => updateProxyAuth({ password: e.target.value })}
                            placeholder="optional"
                            autoComplete="off"
                            className="bg-background border-border"
                          />
                        </div>
                      </div>

                      <div className="rounded-lg bg-muted p-3 border border-border">
                        <p className="text-xs text-muted-foreground">
                          <strong>Proxy URL:</strong>{' '}
                          <code className="bg-black/5 dark:bg-white/10 px-1 rounded">
                            {settings.proxy.type}://{settings.proxy.host}:{settings.proxy.port}
                          </code>
                        </p>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Client Certificate Override */}
            <div className="space-y-4 rounded-lg border border-border p-4 bg-background">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <div className="flex items-center">
                    <Label
                      htmlFor={`${uid}-client-certificate-for-this-request`}
                      className="text-base font-medium"
                    >
                      Client certificate for this request
                    </Label>
                    <DesktopOnlyBadge title="Browsers don't allow JavaScript to present a client certificate. mTLS is only enforced in the Electron desktop app." />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Use a custom client certificate (mTLS)
                  </p>
                </div>
                <Switch
                  id={`${uid}-client-certificate-for-this-request`}
                  checked={!!settings?.clientCert}
                  onCheckedChange={handleCertOverrideToggle}
                  aria-label="Toggle custom client certificate"
                />
              </div>

              {settings?.clientCert && (
                <CertificateOverride
                  clientCert={settings.clientCert}
                  onCertChange={(cert) =>
                    // EOPT(maintainability): cert can be undefined to clear the
                    // override; Partial<T> can't model that under EOPT, so we
                    // assert through unknown to preserve the existing contract.
                    onSettingsChange({ clientCert: cert } as Partial<RequestSettings>)
                  }
                />
              )}
            </div>

            {/* CA Certificate Override */}
            <div className="space-y-4 rounded-lg border border-border p-4 bg-background">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <div className="flex items-center">
                    <Label
                      htmlFor={`${uid}-ca-certificate-for-this-request`}
                      className="text-base font-medium"
                    >
                      CA certificate for this request
                    </Label>
                    <DesktopOnlyBadge title="Custom CA trust requires Node's TLS stack. Only enforced in the Electron desktop app." />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Trust a custom CA bundle for this request only
                  </p>
                </div>
                <Switch
                  id={`${uid}-ca-certificate-for-this-request`}
                  checked={!!settings?.caCert}
                  onCheckedChange={handleCaOverrideToggle}
                  aria-label="Toggle custom CA certificate"
                />
              </div>

              {settings?.caCert && (
                <textarea
                  value={settings.caCert.pem}
                  onChange={(e) => onSettingsChange({ caCert: { pem: e.target.value } })}
                  aria-label="CA certificate PEM"
                  placeholder="-----BEGIN CERTIFICATE-----&#10;..."
                  spellCheck={false}
                  className={cn(
                    'w-full min-h-[100px] rounded-md bg-background border border-border',
                    'p-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/50',
                    'focus:outline-none focus:ring-2 focus:ring-sp-accent/40 resize-y'
                  )}
                />
              )}
            </div>
          </section>
        </>
      ) : (
        <div className="rounded-sp-panel border border-sp-line bg-sp-surface-lo/40 p-4">
          <div className="flex items-center justify-between mb-3">
            <p className="sp-label">Workspace defaults</p>
            <p className="text-sp-11 text-sp-dim">Toggle override above to customize</p>
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
            <div className="flex items-center justify-between border-b border-sp-line pb-1.5">
              <dt className="text-muted-foreground">Timeout</dt>
              <dd className="font-mono text-sp-text/90">
                {(globalSettings.defaultTimeout / 1000).toFixed(0)}s
              </dd>
            </div>
            <div className="flex items-center justify-between border-b border-sp-line pb-1.5">
              <dt className="text-muted-foreground">Follow redirects</dt>
              <dd className="font-mono text-sp-text/90">
                {globalSettings.followRedirects ? 'Yes' : 'No'}
              </dd>
            </div>
            <div className="flex items-center justify-between border-b border-sp-line pb-1.5">
              <dt className="text-muted-foreground">Verify SSL</dt>
              <dd className="font-mono text-sp-text/90">
                {globalSettings.verifySsl ? 'Yes' : 'No'}
              </dd>
            </div>
            <div className="flex items-center justify-between border-b border-sp-line pb-1.5">
              <dt className="text-muted-foreground">Proxy</dt>
              <dd className="font-mono text-sp-text/90 truncate ml-2">
                {globalSettings.proxy.enabled
                  ? `${globalSettings.proxy.type}://${globalSettings.proxy.host}:${globalSettings.proxy.port}`
                  : 'Disabled'}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
}
