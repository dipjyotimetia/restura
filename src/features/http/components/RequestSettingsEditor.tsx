'use client';

import { MAX_PROXY_TIMEOUT_MS } from '@shared/protocol/proxy-limits';
import { isManualProxyType } from '@shared/types/security';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { DesktopOnlyBadge } from '@/components/shared/DesktopOnlyBadge';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { ProxySignInMethod } from '@/components/shared/ProxySignInMethod';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { HelpTip } from '@/components/ui/spatial';
import { Switch } from '@/components/ui/switch';
import { resolveEffectiveSettings } from '@/features/http/lib/effectiveSettings';
import type { RequestSettingsPatch } from '@/features/http/lib/settingsPatch';
import { FieldWarning } from '@/features/settings/components/SettingsSectionPrimitives';
import { wholeNumber } from '@/hooks/useNumberDraft';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { cn } from '@/lib/shared/utils';
import type {
  GlobalSettings,
  HttpVersionPreference,
  MinTlsVersion,
  ProxyConfig,
  RequestSettings,
  RequestSettingsOverride,
} from '@/types';
import { CertificateOverride } from './CertificateOverride';
import { ProxyBypassNote } from './ProxyBypassNote';

const HTTP_VERSION_OPTIONS: ReadonlyArray<{ value: HttpVersionPreference; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'http1.1', label: 'HTTP/1.1 only' },
  { value: 'http2', label: 'HTTP/2 only' },
  { value: 'h2c-prior-knowledge', label: 'HTTP/2 cleartext (h2c, prior knowledge)' },
];

const DESKTOP_SETTINGS_TITLE =
  'On the web, the browser and its runtime decide the HTTP version, proxy and TLS. These settings take effect in the desktop app.';

/** Fields that belong to the switch above them. */
const DEPENDENT = 'space-y-4 pl-4';

interface SwitchRowProps {
  label: string;
  help?: string;
  /** What a risky value does. Shown only while the switch has that value. */
  warning?: string | false;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function SwitchRow({ label, help, warning, checked, onChange }: SwitchRowProps) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <Label htmlFor={id}>{label}</Label>
          {help && !warning && <HelpTip label={label}>{help}</HelpTip>}
        </div>
        {warning && <FieldWarning>{warning}</FieldWarning>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** The proxy a request without its own settings goes through, as Settings names it. */
function inheritedProxy(proxy: ProxyConfig | undefined): string | undefined {
  if (!proxy?.enabled) return undefined;
  if (proxy.type === 'system') return 'System';
  if (proxy.type === 'pac') return 'PAC';
  const host = proxy.host.trim();
  return isManualProxyType(proxy.type) && host ? `${host}:${proxy.port}` : undefined;
}

/**
 * What a request takes from Settings that its user should know about. Nothing
 * on web, where the browser checks certificates itself and no proxy applies.
 */
function InheritedSettings({ globalSettings }: { globalSettings: GlobalSettings }) {
  if (!hasCapability('http.proxy.perRequest')) return null;
  const proxy = inheritedProxy(globalSettings.proxy);
  return (
    <>
      {globalSettings.verifySsl === false && (
        <FieldWarning>
          Verify SSL certificates is off in Settings, so a server can be impersonated.
        </FieldWarning>
      )}
      {proxy && <p className="text-sp-12 text-sp-muted">Proxy from Settings: {proxy}</p>}
    </>
  );
}

function Field({
  id,
  label,
  help,
  children,
}: {
  id: string;
  label: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <Label htmlFor={id}>{label}</Label>
        {help && <HelpTip label={label}>{help}</HelpTip>}
      </div>
      {children}
    </div>
  );
}

interface RequestSettingsEditorProps {
  settings: RequestSettingsOverride | undefined;
  globalSettings: GlobalSettings;
  onSettingsChange: (updates: RequestSettingsPatch) => void;
  onToggleOverride: (enabled: boolean) => void;
  onProxyOverrideChange: (useOverride: boolean) => void;
}

/** A request's Settings tab. Shared rows use the same words as Settings > Requests. */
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
  const httpVersionCapable = hasCapability('http.version');

  // Shares the executor's fold so the controls below display exactly the
  // effective settings that will reach the wire (no per-request override → the
  // global defaults), and enabling override seeds the identical object.
  const effective: RequestSettings = resolveEffectiveSettings(settings, globalSettings);
  const proxy = settings?.proxy;

  // Per-request proxy credentials are typed inline (a plain string SecretValue).
  const proxyAuth = proxy?.auth;
  const proxyAuthUsername = typeof proxyAuth?.username === 'string' ? proxyAuth.username : '';
  const proxyAuthPassword = typeof proxyAuth?.password === 'string' ? proxyAuth.password : '';

  const updateProxyAuth = (patch: Partial<NonNullable<ProxyConfig['auth']>>) => {
    if (!proxy) return;
    const username = patch.username ?? proxyAuthUsername;
    // Keep an untouched password verbatim: a SecretRef handle can't be displayed.
    const password = patch.password !== undefined ? patch.password : (proxyAuth?.password ?? '');
    // Drop the auth key only when there's nothing to keep (a handle is never "empty").
    const passwordEmpty = typeof password === 'string' ? password === '' : false;
    const basic = (patch.scheme ?? proxyAuth?.scheme ?? 'basic') === 'basic';
    if (basic && !username && passwordEmpty) {
      const { auth: _omit, ...restProxy } = proxy;
      void _omit;
      onSettingsChange({ proxy: restProxy });
    } else {
      const auth = { ...proxyAuth, ...patch, username, password };
      onSettingsChange({ proxy: { ...proxy, auth } });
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
    <div className="space-y-6">
      <SwitchRow
        label="Use custom settings for this request"
        checked={!!settings}
        onChange={onToggleOverride}
      />
      {!settings && <InheritedSettings globalSettings={globalSettings} />}

      {settings && (
        <>
          <section className="space-y-4">
            <Field id={`${uid}-timeout`} label="Request timeout">
              <div className="flex items-center gap-2">
                <DraftNumberInput
                  id={`${uid}-timeout`}
                  value={effective.timeout}
                  toSaved={wholeNumber(0, MAX_PROXY_TIMEOUT_MS)}
                  onValueChange={(timeout) => onSettingsChange({ timeout })}
                  min={0}
                  max={MAX_PROXY_TIMEOUT_MS}
                  step={1000}
                  className="w-40"
                />
                <span className="text-xs text-muted-foreground">
                  {effective.timeout === 0 ? 'ms, no time limit' : 'ms'}
                </span>
              </div>
            </Field>

            <SwitchRow
              label="Follow redirects"
              checked={effective.followRedirects}
              onChange={(followRedirects) => onSettingsChange({ followRedirects })}
            />
            {effective.followRedirects && (
              <div className={DEPENDENT}>
                <Field id={`${uid}-maxRedirects`} label="Max redirects">
                  <DraftNumberInput
                    id={`${uid}-maxRedirects`}
                    value={effective.maxRedirects}
                    toSaved={wholeNumber(0, 50)}
                    onValueChange={(maxRedirects) => onSettingsChange({ maxRedirects })}
                    min={0}
                    max={50}
                    className="w-40"
                  />
                </Field>
                <SwitchRow
                  label="Keep the method on 301 and 302"
                  checked={effective.followOriginalMethod === true}
                  onChange={(followOriginalMethod) => onSettingsChange({ followOriginalMethod })}
                />
                <SwitchRow
                  label="Send Authorization to other hosts on redirect"
                  help="When off, a redirect to another host does not receive the Authorization header."
                  warning={
                    effective.followAuthHeader === true &&
                    'A redirect to another host sends your credentials there.'
                  }
                  checked={effective.followAuthHeader === true}
                  onChange={(followAuthHeader) => onSettingsChange({ followAuthHeader })}
                />
                <SwitchRow
                  label="Remove Referer on redirect"
                  checked={effective.stripReferer === true}
                  onChange={(stripReferer) => onSettingsChange({ stripReferer })}
                />
              </div>
            )}

            <SwitchRow
              label="Encode URL automatically"
              help="Turn off when a server rejects percent-encoded characters."
              checked={effective.encodeUrlAutomatically !== false}
              onChange={(encodeUrlAutomatically) => onSettingsChange({ encodeUrlAutomatically })}
            />
            <SwitchRow
              label="Store and send cookies"
              checked={effective.disableCookieJar !== true}
              onChange={(useCookies) => onSettingsChange({ disableCookieJar: !useCookies })}
            />
          </section>

          <section className="space-y-4">
            <h3 className="flex items-center text-sp-13 font-semibold text-sp-text">
              Proxy and TLS
              <DesktopOnlyBadge title={DESKTOP_SETTINGS_TITLE} />
            </h3>

            <Field id={`${uid}-httpVersion`} label="HTTP version">
              <Select
                value={httpVersionCapable ? (effective.httpVersion ?? 'auto') : 'auto'}
                disabled={!httpVersionCapable}
                onValueChange={(value) =>
                  onSettingsChange({
                    httpVersion: value === 'auto' ? undefined : (value as HttpVersionPreference),
                  })
                }
              >
                <SelectTrigger id={`${uid}-httpVersion`} className="w-full max-w-80">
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
            </Field>

            <SwitchRow
              label="Custom proxy for this request"
              checked={!!proxy}
              onChange={onProxyOverrideChange}
            />
            {proxy && (
              <div className={DEPENDENT}>
                <SwitchRow
                  label="Use a proxy"
                  checked={proxy.enabled}
                  onChange={(enabled) => onSettingsChange({ proxy: { ...proxy, enabled } })}
                />
                {proxy.enabled && (
                  <>
                    <div className="grid grid-cols-3 gap-4">
                      <div className="col-span-2 space-y-2">
                        <div className="flex items-center gap-2">
                          <Label htmlFor={`${uid}-proxyHost`}>Proxy host</Label>
                          {/* The type comes from Settings and can't be changed here. */}
                          {proxy.type !== 'http' && (
                            <span className="text-xs text-muted-foreground">
                              {proxy.type.toUpperCase()}
                            </span>
                          )}
                        </div>
                        <Input
                          id={`${uid}-proxyHost`}
                          value={proxy.host}
                          onChange={(e) =>
                            onSettingsChange({ proxy: { ...proxy, host: e.target.value } })
                          }
                          placeholder="proxy.example.com"
                        />
                      </div>
                      <Field id={`${uid}-proxyPort`} label="Port">
                        <DraftNumberInput
                          id={`${uid}-proxyPort`}
                          value={proxy.port}
                          toSaved={wholeNumber(1, 65535)}
                          onValueChange={(port) => onSettingsChange({ proxy: { ...proxy, port } })}
                          min={1}
                          max={65535}
                        />
                      </Field>
                    </div>

                    <ProxySignInMethod
                      value={proxyAuth?.scheme}
                      onChange={(scheme) => updateProxyAuth({ scheme })}
                    />
                    <div className="grid grid-cols-2 gap-4">
                      <Field id={`${uid}-proxyUser`} label="Username">
                        <Input
                          id={`${uid}-proxyUser`}
                          value={proxyAuthUsername}
                          onChange={(e) => updateProxyAuth({ username: e.target.value })}
                          autoComplete="off"
                        />
                      </Field>
                      <Field id={`${uid}-proxyPass`} label="Password">
                        <Input
                          id={`${uid}-proxyPass`}
                          type="password"
                          value={proxyAuthPassword}
                          onChange={(e) => updateProxyAuth({ password: e.target.value })}
                          autoComplete="off"
                        />
                      </Field>
                    </div>

                    <ProxyBypassNote
                      hosts={proxy.bypassList}
                      onUseProxy={() => onSettingsChange({ proxy: { ...proxy, bypassList: [] } })}
                    />
                  </>
                )}
              </div>
            )}

            <SwitchRow
              label="Verify SSL certificates"
              help="Turn this off only for development servers you trust."
              warning={
                !effective.verifySsl &&
                'Certificates are not checked, so a server can be impersonated. Use this only with development servers you trust.'
              }
              checked={effective.verifySsl}
              onChange={(verifySsl) => onSettingsChange({ verifySsl })}
            />

            <SwitchRow
              label="Client certificate for this request"
              checked={!!settings.clientCert}
              onChange={handleCertOverrideToggle}
            />
            {settings.clientCert && (
              <div className={DEPENDENT}>
                <CertificateOverride
                  keepOpenOnFormatChange
                  clientCert={settings.clientCert}
                  onCertChange={(cert) =>
                    // EOPT(maintainability): cert can be undefined to clear the
                    // override; Partial<T> can't model that under EOPT, so we
                    // assert through unknown to preserve the existing contract.
                    onSettingsChange({ clientCert: cert } as Partial<RequestSettings>)
                  }
                />
              </div>
            )}

            <SwitchRow
              label="CA certificate for this request"
              checked={!!settings.caCert}
              onChange={handleCaOverrideToggle}
            />
            {settings.caCert && (
              <textarea
                value={settings.caCert.pem}
                onChange={(e) => onSettingsChange({ caCert: { pem: e.target.value } })}
                aria-label="CA certificate PEM"
                placeholder="-----BEGIN CERTIFICATE-----&#10;..."
                spellCheck={false}
                className={cn(
                  'w-full min-h-[100px] rounded-sp-btn bg-sp-field border border-sp-line',
                  'p-2 font-mono text-xs text-foreground placeholder:text-sp-dim',
                  'focus:outline-none focus:ring-2 focus:ring-sp-accent/40 resize-y'
                )}
              />
            )}

            <button
              type="button"
              onClick={() => setTlsAdvancedOpen((v) => !v)}
              aria-expanded={tlsAdvancedOpen}
              className="flex items-center gap-1.5 rounded-sp-chip text-sp-12 text-sp-muted transition-colors hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
            >
              <ChevronDown
                size={14}
                className={cn('transition-transform', tlsAdvancedOpen && 'rotate-180')}
              />
              TLS (advanced)
            </button>
            {tlsAdvancedOpen && (
              <div className={DEPENDENT}>
                <SwitchRow
                  label="Use server cipher suite order"
                  checked={effective.serverCipherOrder === true}
                  onChange={(serverCipherOrder) => onSettingsChange({ serverCipherOrder })}
                />
                <Field id={`${uid}-minTlsVersion`} label="Minimum TLS version">
                  <Select
                    value={effective.minTlsVersion ?? 'default'}
                    onValueChange={(value) =>
                      onSettingsChange({
                        minTlsVersion: value === 'default' ? undefined : (value as MinTlsVersion),
                      })
                    }
                  >
                    <SelectTrigger id={`${uid}-minTlsVersion`} className="w-40">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">Default</SelectItem>
                      <SelectItem value="TLSv1">TLSv1.0</SelectItem>
                      <SelectItem value="TLSv1.1">TLSv1.1</SelectItem>
                      <SelectItem value="TLSv1.2">TLSv1.2</SelectItem>
                      <SelectItem value="TLSv1.3">TLSv1.3</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field
                  id={`${uid}-cipherSuites`}
                  label="Cipher suites"
                  help="OpenSSL format, colon-separated. Empty uses the default."
                >
                  <Input
                    id={`${uid}-cipherSuites`}
                    value={effective.cipherSuites ?? ''}
                    onChange={(e) => onSettingsChange({ cipherSuites: e.target.value })}
                    placeholder="ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384"
                    className="font-mono"
                  />
                </Field>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
