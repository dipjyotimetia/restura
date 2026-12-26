import { RESPONSE_LIMIT_MB } from '@shared/protocol/proxy-limits';
import { isManualProxyType } from '@shared/types/security';
import { X } from 'lucide-react';
import { useState } from 'react';
import { PROXY_SIGN_IN_HINTS, ProxySignInMethod } from '@/components/shared/ProxySignInMethod';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Segmented, Stepper, TextField, ToggleField } from '@/components/ui/spatial';
import SecretInput from '@/features/auth/components/SecretInput';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isKeyPress } from '@/lib/shared/ime';
import { cn } from '@/lib/shared/utils';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { GrpcUnknownFieldsMode, MinTlsVersion, ProxyType } from '@/types';
import {
  FieldError,
  FieldGroup,
  FieldRow,
  FieldWarning,
  SectionHeader,
} from '../components/SettingsSectionPrimitives';
import { parseBypassEntry, parseProxyHost } from '../lib/proxyFields';

export function RequestsSection({ onManageCookies }: { onManageCookies: () => void }) {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const followRedirects = settings.followRedirects ?? true;
  const followAuthHeader = settings.followAuthHeader === true;
  const verifySsl = settings.verifySsl ?? true;

  return (
    <>
      <SectionHeader title="Requests" />
      <FieldGroup label="Limits">
        <FieldRow
          label="Default timeout"
          control={
            <Stepper
              value={Math.round((settings.defaultTimeout ?? 30000) / 1000)}
              onChange={(value) => updateSettings({ defaultTimeout: Math.max(1, value) * 1000 })}
              min={1}
              max={600}
              step={5}
              unit="s"
              ariaLabel="Default timeout in seconds"
            />
          }
        />
        <FieldRow
          label="Response size limit"
          help={`Reading stops at this size, counted after decompression. Up to ${RESPONSE_LIMIT_MB.max} MB; high values need a lot of memory. Send and download has no limit.`}
          desktopOnly="The web app has its own limit: 10 MB, or what the person running a self-hosted server set."
          control={
            <Stepper
              value={settings.maxResponseMb ?? RESPONSE_LIMIT_MB.default}
              onChange={(value) => updateSettings({ maxResponseMb: Math.round(value) })}
              min={RESPONSE_LIMIT_MB.min}
              max={RESPONSE_LIMIT_MB.max}
              step={10}
              unit="MB"
              ariaLabel="Response size limit in megabytes"
            />
          }
        />
      </FieldGroup>
      <FieldGroup label="Redirects">
        <FieldRow
          label="Follow redirects"
          control={
            <ToggleField
              checked={followRedirects}
              onChange={(value) => updateSettings({ followRedirects: value })}
              ariaLabel="Follow redirects"
            />
          }
        />
        {followRedirects && (
          <>
            <FieldRow
              label="Max redirects"
              control={
                <Stepper
                  value={settings.maxRedirects ?? 10}
                  onChange={(value) => updateSettings({ maxRedirects: value })}
                  min={0}
                  max={50}
                  ariaLabel="Max redirects"
                />
              }
            />
            <FieldRow
              label="Keep the method on 301 and 302"
              control={
                <ToggleField
                  checked={settings.followOriginalMethod === true}
                  onChange={(value) => updateSettings({ followOriginalMethod: value })}
                  ariaLabel="Keep the method on 301 and 302"
                />
              }
            />
            <FieldRow
              label="Send Authorization to other hosts on redirect"
              {...(followAuthHeader
                ? {
                    note: (
                      <FieldWarning>
                        A redirect to another host sends your credentials there.
                      </FieldWarning>
                    ),
                  }
                : {
                    help: 'When off, a redirect to another host does not receive the Authorization header.',
                  })}
              control={
                <ToggleField
                  checked={followAuthHeader}
                  onChange={(value) => updateSettings({ followAuthHeader: value })}
                  ariaLabel="Send Authorization to other hosts on redirect"
                />
              }
            />
            <FieldRow
              label="Remove Referer on redirect"
              control={
                <ToggleField
                  checked={settings.stripReferer === true}
                  onChange={(value) => updateSettings({ stripReferer: value })}
                  ariaLabel="Remove Referer on redirect"
                />
              }
            />
          </>
        )}
      </FieldGroup>
      <FieldGroup label="URL and cookies">
        <FieldRow
          label="Encode URL automatically"
          help="Turn this off when a server rejects percent-encoded characters."
          control={
            <ToggleField
              checked={settings.encodeUrlAutomatically !== false}
              onChange={(value) => updateSettings({ encodeUrlAutomatically: value })}
              ariaLabel="Encode URL automatically"
            />
          }
        />
        <FieldRow
          label="Store and send cookies"
          control={
            <div className="flex items-center gap-3">
              <Button variant="ghost" size="sm" onClick={onManageCookies}>
                Manage cookies
              </Button>
              <ToggleField
                checked={settings.disableCookieJar !== true}
                onChange={(value) => updateSettings({ disableCookieJar: !value })}
                ariaLabel="Store and send cookies"
              />
            </div>
          }
        />
      </FieldGroup>
      {/* Browsers always check certificates and choose the TLS settings themselves. */}
      {hasCapability('http.tls.minVersion') && (
        <FieldGroup label="TLS (advanced)">
          <FieldRow
            label="Verify SSL certificates"
            {...(verifySsl
              ? { help: 'Turn this off only for development servers you trust.' }
              : {
                  note: (
                    <FieldWarning>
                      Certificates are not checked, so a server can be impersonated. Use this only
                      with development servers you trust.
                    </FieldWarning>
                  ),
                })}
            control={
              <ToggleField
                checked={verifySsl}
                onChange={(value) => updateSettings({ verifySsl: value })}
                ariaLabel="Verify SSL certificates"
              />
            }
          />
          <FieldRow
            label="Use server cipher suite order"
            control={
              <ToggleField
                checked={settings.serverCipherOrder === true}
                onChange={(value) => updateSettings({ serverCipherOrder: value })}
                ariaLabel="Use server cipher suite order"
              />
            }
          />
          <FieldRow
            label="Minimum TLS version"
            control={
              <Segmented<'default' | MinTlsVersion>
                value={settings.minTlsVersion ?? 'default'}
                onChange={(value) =>
                  updateSettings(
                    value === 'default'
                      ? ({ minTlsVersion: undefined } as Partial<typeof settings>)
                      : { minTlsVersion: value }
                  )
                }
                size="sm"
                options={[
                  { value: 'default', label: 'Default' },
                  { value: 'TLSv1', label: '1.0' },
                  { value: 'TLSv1.1', label: '1.1' },
                  { value: 'TLSv1.2', label: '1.2' },
                  { value: 'TLSv1.3', label: '1.3' },
                ]}
                ariaLabel="Minimum TLS version"
              />
            }
          />
          <FieldRow
            label="Cipher suites"
            help="A colon-separated list in OpenSSL format. Empty uses the default."
            control={
              <TextField
                mono
                aria-label="Cipher suites"
                placeholder="ECDHE-RSA-AES128-GCM-SHA256"
                value={settings.cipherSuites ?? ''}
                onChange={(event) => updateSettings({ cipherSuites: event.target.value })}
                className="w-[260px]"
              />
            }
          />
        </FieldGroup>
      )}
      <FieldGroup label="gRPC">
        <FieldRow
          label="Unknown request fields"
          help="Fields that the method's input message does not define. Warn flags them and sends without them, Block refuses to send, Off drops them silently."
          control={
            <Segmented<GrpcUnknownFieldsMode>
              value={settings.grpcUnknownFields ?? 'warn'}
              onChange={(value) => updateSettings({ grpcUnknownFields: value })}
              size="sm"
              options={[
                { value: 'warn', label: 'Warn' },
                { value: 'block', label: 'Block' },
                { value: 'off', label: 'Off' },
              ]}
              ariaLabel="Unknown gRPC request fields"
            />
          }
        />
      </FieldGroup>
      <FieldGroup label="History">
        <FieldRow
          label="Save history"
          control={
            <ToggleField
              checked={settings.autoSaveHistory ?? true}
              onChange={(value) => updateSettings({ autoSaveHistory: value })}
              ariaLabel="Save history"
            />
          }
        />
        <FieldRow
          label="Max history items"
          help="Older requests are deleted. Favorites are kept."
          control={
            <Stepper
              value={settings.maxHistoryItems ?? 100}
              onChange={(value) => updateSettings({ maxHistoryItems: value })}
              min={10}
              max={5000}
              step={10}
              ariaLabel="Max history items"
            />
          }
        />
      </FieldGroup>
    </>
  );
}

const PROXY_TYPES: ReadonlyArray<{ value: Exclude<ProxyType, 'none'>; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'pac', label: 'PAC' },
  { value: 'http', label: 'HTTP' },
  { value: 'https', label: 'HTTPS' },
  { value: 'socks4', label: 'SOCKS4' },
  { value: 'socks5', label: 'SOCKS5' },
];

/** One width for every proxy field, with room for two of the password's buttons. */
const PROXY_FIELD = 'w-[280px]';

export function ProxySection() {
  const proxy = useSettingsStore((s) => s.settings.proxy);
  const setProxyEnabled = useSettingsStore((s) => s.setProxyEnabled);
  const updateProxy = useSettingsStore((s) => s.updateProxy);
  const updateProxyAuth = useSettingsStore((s) => s.updateProxyAuth);
  const addBypassHost = useSettingsStore((s) => s.addBypassHost);
  const removeBypassHost = useSettingsStore((s) => s.removeBypassHost);
  const manual = proxy.type === 'none' || isManualProxyType(proxy.type);
  const scheme = proxy.auth?.scheme ?? 'basic';
  const usesNtlm = scheme === 'ntlm' && !proxy.type.startsWith('socks');
  const needsPassword = scheme !== 'negotiate' || proxy.type.startsWith('socks');
  const bypassList = proxy.bypassList ?? [];
  const [newBypass, setNewBypass] = useState('');
  const [bypassError, setBypassError] = useState<string | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);
  const commitBypass = () => {
    if (!newBypass.trim()) return;
    const host = parseBypassEntry(newBypass);
    if (!host) {
      setBypassError(
        `"${newBypass.trim()}" is not a host. Use a name, an IP address, a wildcard such as *.example.com, or a range such as 10.0.0.0/8.`
      );
      return;
    }
    addBypassHost(host);
    setNewBypass('');
  };
  // Read once the field is left: a pasted address loses its scheme and fills in the port.
  const settleHost = () => {
    const parsed = parseProxyHost(proxy.host);
    setHostError(parsed ? null : 'Enter a host name or an IP address, such as proxy.example.com.');
    if (parsed && (parsed.host !== proxy.host || parsed.port !== undefined)) updateProxy(parsed);
  };

  return (
    <>
      <SectionHeader
        title="Proxy"
        desktopOnly="Browsers can't use a proxy chosen by an app. These settings take effect in the desktop app."
      />
      <FieldGroup>
        <FieldRow
          label="Enable proxy"
          control={
            <ToggleField
              checked={proxy.enabled}
              onChange={setProxyEnabled}
              ariaLabel="Enable proxy"
            />
          }
        />
        {proxy.enabled && (
          <FieldRow
            label="Type"
            help="System follows your computer's proxy setting. PAC runs a proxy script. Both choose per address."
            control={
              <Select
                value={proxy.type === 'none' ? 'http' : proxy.type}
                onValueChange={(type) => updateProxy({ type: type as ProxyType })}
              >
                <SelectTrigger aria-label="Proxy type" className={cn('h-8', PROXY_FIELD)}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROXY_TYPES.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
        )}
        {proxy.enabled && proxy.type === 'pac' && (
          <FieldRow
            label="PAC file address"
            help="The file is read again every 10 minutes."
            control={
              <TextField
                mono
                type="url"
                aria-label="PAC file address"
                placeholder="http://proxy.example.com/proxy.pac"
                value={proxy.pacUrl ?? ''}
                onChange={(event) => updateProxy({ pacUrl: event.target.value })}
                className={PROXY_FIELD}
              />
            }
          />
        )}
        {proxy.enabled && manual && (
          <>
            <FieldRow
              label="Host"
              note={hostError && <FieldError>{hostError}</FieldError>}
              control={
                <TextField
                  mono
                  aria-label="Proxy host"
                  aria-invalid={hostError !== null}
                  placeholder="proxy.example.com"
                  value={proxy.host}
                  onChange={(event) => updateProxy({ host: event.target.value })}
                  onBlur={settleHost}
                  className={PROXY_FIELD}
                />
              }
            />
            <FieldRow
              label="Port"
              control={
                <Stepper
                  value={proxy.port}
                  onChange={(value) => updateProxy({ port: value })}
                  min={1}
                  max={65535}
                  ariaLabel="Proxy port"
                />
              }
            />
          </>
        )}
      </FieldGroup>
      {proxy.enabled && (
        <>
          <FieldGroup label="Authentication">
            {!proxy.type.startsWith('socks') && (
              <FieldRow
                label="Sign-in method"
                help={PROXY_SIGN_IN_HINTS[scheme]}
                control={
                  <ProxySignInMethod
                    value={scheme}
                    onChange={(next) => updateProxyAuth({ scheme: next })}
                    className={PROXY_FIELD}
                  />
                }
              />
            )}
            {needsPassword && (
              <>
                <FieldRow
                  label="Username"
                  control={
                    <TextField
                      mono
                      aria-label="Proxy username"
                      placeholder={usesNtlm ? 'DOMAIN\\user' : 'proxy-user'}
                      value={proxy.auth?.username ?? ''}
                      onChange={(event) => updateProxyAuth({ username: event.target.value })}
                      className={PROXY_FIELD}
                    />
                  }
                />
                <FieldRow
                  label="Password"
                  htmlFor="proxy-password"
                  control={
                    <SecretInput
                      id="proxy-password"
                      value={proxy.auth?.password}
                      onChange={(password) => updateProxyAuth({ password })}
                      storageLabel="Proxy password"
                      // The keychain and external secret buttons go under the field.
                      className={cn(PROXY_FIELD, '[&>input]:basis-full')}
                    />
                  }
                />
              </>
            )}
          </FieldGroup>
          <FieldGroup
            label="Bypass list"
            help={
              <>
                Hosts that skip the proxy. Wildcards such as{' '}
                <span className="font-mono">*.example.com</span> and ranges such as{' '}
                <span className="font-mono">10.0.0.0/8</span> work.
              </>
            }
          >
            <div className="space-y-3 pt-2">
              {bypassList.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {bypassList.map((host) => (
                    <Badge
                      key={host}
                      variant="mono"
                      className="gap-1.5 h-7 pl-2.5 pr-1.5 rounded-sp-pill text-sp-11-5 text-sp-text"
                    >
                      {host}
                      <button
                        type="button"
                        onClick={() => removeBypassHost(host)}
                        aria-label={`Remove ${host} from bypass list`}
                        className={cn(
                          'inline-flex items-center justify-center w-4 h-4 rounded-full',
                          'text-sp-muted hover:text-danger transition-colors',
                          'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
                        )}
                      >
                        <X size={11} />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2">
                <TextField
                  mono
                  placeholder="internal.example.com"
                  aria-label="Host to bypass"
                  value={newBypass}
                  onChange={(event) => {
                    setNewBypass(event.target.value);
                    setBypassError(null);
                  }}
                  onKeyDown={(event) => {
                    if (isKeyPress(event, 'Enter')) {
                      event.preventDefault();
                      commitBypass();
                    }
                  }}
                  className="flex-1"
                />
                <Button variant="outline" onClick={commitBypass} disabled={!newBypass.trim()}>
                  Add host
                </Button>
              </div>
              {bypassError && <FieldError>{bypassError}</FieldError>}
            </div>
          </FieldGroup>
        </>
      )}
    </>
  );
}
