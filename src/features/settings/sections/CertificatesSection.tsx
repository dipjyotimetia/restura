import { Trash2 } from 'lucide-react';
import { type ChangeEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CertificateOverride } from '@/features/http/components/CertificateOverride';
import { readFileAsText } from '@/lib/shared/file-utils';
import { looksLikePemCertificate } from '@/lib/shared/pemValidation';
import { cn } from '@/lib/shared/utils';
import { clientCertKeyMaterialAllowed, useSettingsStore } from '@/store/useSettingsStore';
import type { ClientCert } from '@/types';
import { FieldGroup, FieldWarning, SectionHeader } from '../components/SettingsSectionPrimitives';

const PEM_AREA = cn(
  'w-full rounded-sp-btn bg-sp-field border border-sp-line',
  'p-2 font-mono text-sp-11-5 text-sp-text placeholder:text-sp-dim',
  'outline-none! focus-visible:ring-2 focus-visible:ring-sp-accent',
  'transition-colors resize-y'
);

export function CertificatesSection() {
  const settings = useSettingsStore((s) => s.settings);
  const setClientCert = useSettingsStore((s) => s.setClientCert);
  const setCaCert = useSettingsStore((s) => s.setCaCert);
  const [caFileName, setCaFileName] = useState('');
  const [pastedCa, setPastedCa] = useState(settings.caCert?.pem ?? '');
  const caFileInputRef = useRef<HTMLInputElement>(null);

  const handleCaFileSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      if (!looksLikePemCertificate(text)) {
        toast.error('That file does not look like a PEM certificate (missing BEGIN CERTIFICATE).');
        e.target.value = '';
        return;
      }
      setCaFileName(file.name);
      setPastedCa('');
      setCaCert({ pem: text });
      toast.success(`CA loaded from ${file.name}`);
    } catch {
      toast.error('Failed to read certificate file');
    }
    e.target.value = '';
  };

  const handleCaPaste = (value: string) => {
    setPastedCa(value);
    setCaFileName('');
    // Only commit valid-looking PEM to the store — consistent with the
    // file-select path, which rejects non-PEM. The textarea keeps whatever was
    // typed (with the inline warning below) so a partial/invalid paste never
    // persists an unusable CA that would fail later at the TLS handshake.
    const trimmed = value.trim();
    if (trimmed && looksLikePemCertificate(trimmed)) {
      setCaCert({ pem: trimmed });
    } else {
      setCaCert(undefined);
    }
  };

  const handleClearCa = () => {
    setCaCert(undefined);
    setCaFileName('');
    setPastedCa('');
    if (caFileInputRef.current) caFileInputRef.current.value = '';
  };

  const hasCa = !!settings.caCert?.pem;
  const certificatesWork = clientCertKeyMaterialAllowed();

  return (
    <>
      <SectionHeader title="Certificates" />

      {/* Web shows only a stored client certificate, so that it can be removed. */}
      {(certificatesWork || settings.clientCert) && (
        <FieldGroup label="Client certificate (mTLS)">
          <div className="pt-3">
            <CertificateOverride clientCert={settings.clientCert} onCertChange={setClientCert} />
          </div>
        </FieldGroup>
      )}

      {certificatesWork && (
        <FieldGroup
          label="Custom CA certificate"
          help="Restura already trusts the certificates installed on this computer. A custom CA replaces them for Restura's requests."
        >
          <div className="space-y-3 pt-2">
            {hasCa && (
              <FieldWarning>
                This CA replaces the certificates installed on this computer for Restura&rsquo;s
                requests. Keep it only if you trust it.
              </FieldWarning>
            )}
            <div className="flex items-center gap-2">
              <input
                ref={caFileInputRef}
                type="file"
                accept=".pem,.crt,.cer"
                onChange={handleCaFileSelect}
                className="hidden"
                aria-label="Choose CA certificate file"
              />
              <Button variant="outline" size="sm" onClick={() => caFileInputRef.current?.click()}>
                Choose certificate file
              </Button>
              {caFileName && (
                <span className="min-w-0 truncate text-sp-12 text-sp-muted">{caFileName}</span>
              )}
              {hasCa && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto text-sp-muted hover:text-danger"
                  onClick={handleClearCa}
                  aria-label="Clear CA certificate"
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              )}
            </div>
            <div>
              <label htmlFor="ca-pem-paste" className="mb-1 block text-sp-12 text-sp-muted">
                PEM bundle
              </label>
              <textarea
                id="ca-pem-paste"
                value={pastedCa}
                onChange={(e) => handleCaPaste(e.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----&#10;..."
                spellCheck={false}
                className={cn(PEM_AREA, 'min-h-[120px]')}
              />
              {pastedCa.trim() !== '' && !looksLikePemCertificate(pastedCa) && (
                <FieldWarning>
                  This doesn&rsquo;t look like a PEM certificate yet (missing BEGIN CERTIFICATE).
                </FieldWarning>
              )}
            </div>
          </div>
        </FieldGroup>
      )}

      <PerDomainCertificates />
    </>
  );
}

/** Host[:port] input shared by both per-domain editors. */
function HostScopeFields({
  host,
  port,
  onHostChange,
  onPortChange,
}: {
  host: string;
  port: number | undefined;
  onHostChange: (v: string) => void;
  onPortChange: (v: number | undefined) => void;
}) {
  return (
    <div className="flex flex-1 items-center gap-2">
      <input
        value={host}
        onChange={(e) => onHostChange(e.target.value)}
        aria-label="Host or host pattern"
        placeholder="api.example.com or *.example.com"
        spellCheck={false}
        className={cn(
          'flex-1 h-8 px-2 rounded-sp-btn bg-sp-field border border-sp-line',
          'font-mono text-sp-11-5 text-sp-text placeholder:text-sp-dim',
          'outline-none! focus-visible:ring-2 focus-visible:ring-sp-accent'
        )}
      />
      <input
        value={port ?? ''}
        onChange={(e) => {
          const v = e.target.value.trim();
          if (v === '') {
            onPortChange(undefined);
            return;
          }
          // Guard against NaN / out-of-range: a non-numeric paste would
          // otherwise persist `port: NaN` into the host entry.
          const n = Number(v);
          if (Number.isFinite(n) && n >= 1 && n <= 65535) onPortChange(n);
        }}
        inputMode="numeric"
        aria-label="Port"
        placeholder="Port"
        spellCheck={false}
        className={cn(
          'w-20 h-8 px-2 rounded-sp-btn bg-sp-field border border-sp-line',
          'font-mono text-sp-11-5 text-sp-text placeholder:text-sp-dim',
          'outline-none! focus-visible:ring-2 focus-visible:ring-sp-accent'
        )}
      />
    </div>
  );
}

function PerDomainCertificates() {
  const settings = useSettingsStore((s) => s.settings);
  const upsertHostClientCert = useSettingsStore((s) => s.upsertHostClientCert);
  const removeHostClientCert = useSettingsStore((s) => s.removeHostClientCert);
  const upsertHostCaCert = useSettingsStore((s) => s.upsertHostCaCert);
  const removeHostCaCert = useSettingsStore((s) => s.removeHostCaCert);

  const clientCerts = settings.clientCertificates ?? [];
  const caCerts = settings.caCertificates ?? [];

  const newId = () => {
    // crypto.randomUUID is available in the renderer (secure context) and in
    // Electron; fall back to a timestamp-free random for non-secure dev.
    try {
      return crypto.randomUUID();
    } catch {
      return `cert-${Math.random().toString(36).slice(2)}`;
    }
  };

  const mtlsHere = clientCertKeyMaterialAllowed();

  const addClientCert = () =>
    upsertHostClientCert({ id: newId(), host: '', cert: { format: 'pfx' } });
  const addCaCert = () => upsertHostCaCert({ id: newId(), host: '', pem: '' });

  return (
    <>
      {(mtlsHere || clientCerts.length > 0) && (
        <FieldGroup
          label="Per-domain client certificates"
          help={
            <>
              The most specific host wins, and an exact host beats{' '}
              <span className="font-mono">*.wildcard</span>. A match is used instead of the client
              certificate above.
            </>
          }
        >
          {clientCerts.map((entry) => (
            <div key={entry.id} className="space-y-2 py-3">
              <div className="flex items-start gap-2">
                <HostScopeFields
                  host={entry.host}
                  port={entry.port}
                  onHostChange={(host) => upsertHostClientCert({ ...entry, host })}
                  onPortChange={(port) =>
                    upsertHostClientCert(port === undefined ? stripPort(entry) : { ...entry, port })
                  }
                />
                <RemoveButton
                  label="Remove certificate"
                  onClick={() => removeHostClientCert(entry.id)}
                />
              </div>
              <CertificateOverride
                clientCert={entry.cert}
                onCertChange={(cert: ClientCert | undefined) => {
                  // Web / self-host can never use a per-domain certificate, so
                  // "Remove stored certificate" removes the entry; an empty stub
                  // would keep the notice (and the button) on screen. On desktop
                  // clearing keeps the host row for a new upload.
                  if (cert === undefined && !mtlsHere) removeHostClientCert(entry.id);
                  else upsertHostClientCert({ ...entry, cert: cert ?? { format: 'pfx' } });
                }}
              />
            </div>
          ))}
          {/* Without mTLS here (web / self-host) a new entry could never hold a key. */}
          {mtlsHere && (
            <div className="pt-3">
              <Button variant="outline" size="sm" onClick={addClientCert}>
                Add client certificate
              </Button>
            </div>
          )}
        </FieldGroup>
      )}

      {mtlsHere && (
        <FieldGroup label="Per-domain CA certificates">
          <div className="space-y-3 pt-1">
            <p className="text-sp-12 text-sp-muted">
              For a matching host this CA replaces the system&rsquo;s trusted certificates, so
              include every root the chain needs.
            </p>
            {caCerts.length > 0 && (
              <div className="divide-y divide-sp-line">
                {caCerts.map((entry) => (
                  <div key={entry.id} className="space-y-2 py-3 first:pt-0">
                    <div className="flex items-start gap-2">
                      <HostScopeFields
                        host={entry.host}
                        port={entry.port}
                        onHostChange={(host) => upsertHostCaCert({ ...entry, host })}
                        onPortChange={(port) =>
                          upsertHostCaCert(
                            port === undefined ? stripPort(entry) : { ...entry, port }
                          )
                        }
                      />
                      <RemoveButton
                        label="Remove CA certificate"
                        onClick={() => removeHostCaCert(entry.id)}
                      />
                    </div>
                    <textarea
                      value={entry.pem}
                      onChange={(e) => upsertHostCaCert({ ...entry, pem: e.target.value })}
                      aria-label="CA certificate PEM"
                      placeholder="-----BEGIN CERTIFICATE-----&#10;..."
                      spellCheck={false}
                      className={cn(PEM_AREA, 'min-h-[90px]')}
                    />
                  </div>
                ))}
              </div>
            )}
            <Button variant="outline" size="sm" onClick={addCaCert}>
              Add CA certificate
            </Button>
          </div>
        </FieldGroup>
      )}
    </>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="text-sp-muted hover:text-danger"
      onClick={onClick}
      aria-label={label}
    >
      <Trash2 aria-hidden="true" />
    </Button>
  );
}

/** Return a copy of a host-scoped entry with `port` omitted (EOPT-friendly). */
function stripPort<T extends { port?: number }>(entry: T): T {
  const { port: _omit, ...rest } = entry;
  void _omit;
  return rest as T;
}
