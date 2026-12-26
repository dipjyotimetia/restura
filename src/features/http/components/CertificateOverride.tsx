import { type SecretValue, unwrapSecret } from '@shared/secrets/secret-ref';
import { AlertTriangle } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/spatial';
import SecretInput from '@/features/auth/components/SecretInput';
import { readFileAsBase64, readFileAsText } from '@/lib/shared/file-utils';
import { looksLikePemCertificate, looksLikePemPrivateKey } from '@/lib/shared/pemValidation';
import { clientCertKeyMaterialAllowed } from '@/store/useSettingsStore';
import type { ClientCert } from '@/types';

interface CertificateOverrideProps {
  clientCert: ClientCert | undefined;
  onCertChange: (cert: ClientCert | undefined) => void;
  /**
   * Set where an absent certificate closes this editor (a request's Settings
   * tab): switching format then keeps an empty certificate of that format.
   */
  keepOpenOnFormatChange?: boolean;
}

/**
 * mTLS needs Node TLS (desktop). On web and self-host a client certificate can
 * never be presented, and IndexedDB there is not encrypted at rest, so the
 * editor is replaced by a notice: no private key, .pfx bundle or passphrase is
 * accepted into renderer state (ADR-0007, `http.mtls` capability).
 */
export function CertificateOverride(props: CertificateOverrideProps) {
  if (!clientCertKeyMaterialAllowed()) {
    return <ClientCertUnavailableNotice {...props} />;
  }
  return <CertificateOverrideEditor {...props} />;
}

function ClientCertUnavailableNotice({ clientCert, onCertChange }: CertificateOverrideProps) {
  return (
    <div role="note" className="flex items-start gap-2 text-xs text-muted-foreground">
      <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <div className="space-y-2">
        <p>
          Client certificates need the desktop app. The web app doesn't accept or store private
          keys, .pfx files or passphrases.
        </p>
        {clientCert && (
          <Button type="button" variant="outline" size="sm" onClick={() => onCertChange(undefined)}>
            Remove stored certificate
          </Button>
        )}
      </div>
    </div>
  );
}

function CertificateOverrideEditor({
  clientCert,
  onCertChange,
  keepOpenOnFormatChange = false,
}: CertificateOverrideProps) {
  const uid = useId();
  const [certFormat, setCertFormat] = useState<'pfx' | 'pem'>(clientCert?.format ?? 'pfx');
  const [pfxFileName, setPfxFileName] = useState('');
  const [pemCertFileName, setPemCertFileName] = useState('');
  const [pemKeyFileName, setPemKeyFileName] = useState('');
  const pfxRef = useRef<HTMLInputElement>(null);
  const pemCertRef = useRef<HTMLInputElement>(null);
  const pemKeyRef = useRef<HTMLInputElement>(null);
  // File reads are async and can overlap, so a handler merges into the latest
  // cert rather than the one it closed over. A read that started before a clear
  // is dropped, so it cannot bring a cleared key back.
  const latestCert = useRef(clientCert);
  latestCert.current = clientCert;
  const clearGeneration = useRef(0);

  const commitCert = (next: ClientCert | undefined) => {
    latestCert.current = next;
    onCertChange(next);
  };

  const handlePfxSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const generation = clearGeneration.current;
    const base64 = await readFileAsBase64(file);
    if (generation !== clearGeneration.current) return;
    if (!base64) {
      toast.error('That file is empty. Choose a valid .p12 / .pfx bundle.');
      return;
    }
    setPfxFileName(file.name);
    const current = latestCert.current;
    commitCert({
      format: 'pfx',
      pfx: base64,
      ...(current?.passphrase !== undefined && { passphrase: current.passphrase }),
    });
  };

  const handlePemCertSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const generation = clearGeneration.current;
    const text = await readFileAsText(file);
    if (generation !== clearGeneration.current) return;
    if (!looksLikePemCertificate(text)) {
      toast.error('That file does not look like a PEM certificate (missing BEGIN CERTIFICATE).');
      return;
    }
    setPemCertFileName(file.name);
    const current = latestCert.current;
    commitCert({
      format: 'pem',
      cert: text,
      ...(current?.key !== undefined && { key: current.key }),
      ...(current?.passphrase !== undefined && { passphrase: current.passphrase }),
    });
  };

  const handlePemKeySelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const generation = clearGeneration.current;
    const text = await readFileAsText(file);
    if (generation !== clearGeneration.current) return;
    if (!looksLikePemPrivateKey(text)) {
      toast.error('That file does not look like a PEM private key (missing BEGIN PRIVATE KEY).');
      return;
    }
    setPemKeyFileName(file.name);
    const current = latestCert.current;
    commitCert({
      format: 'pem',
      key: text,
      ...(current?.cert !== undefined && { cert: current.cert }),
      ...(current?.passphrase !== undefined && { passphrase: current.passphrase }),
    });
  };

  const handlePassphraseChange = (passphrase: SecretValue) => {
    const current = latestCert.current ?? { format: certFormat };
    // A handle resolves to the masked placeholder (non-empty), so it's kept;
    // only a genuinely empty inline value clears the passphrase.
    if (unwrapSecret(passphrase)) {
      commitCert({ ...current, passphrase });
    } else {
      // Clear passphrase by omitting the key (EOPT-friendly)
      const { passphrase: _omit, ...rest } = current;
      void _omit;
      commitCert(rest);
    }
  };

  const resetCert = (next: ClientCert | undefined) => {
    clearGeneration.current += 1;
    commitCert(next);
    setPfxFileName('');
    setPemCertFileName('');
    setPemKeyFileName('');
  };

  const handleCertFormatSwitch = (fmt: 'pfx' | 'pem') => {
    setCertFormat(fmt);
    resetCert(keepOpenOnFormatChange ? { format: fmt } : undefined);
  };

  return (
    <div className="space-y-4">
      {/* Format selector */}
      <Segmented<'pfx' | 'pem'>
        options={[
          { value: 'pfx', label: 'PFX or P12' },
          { value: 'pem', label: 'PEM' },
        ]}
        value={certFormat}
        onChange={handleCertFormatSwitch}
        size="sm"
        ariaLabel="Certificate format"
      />

      {certFormat === 'pfx' ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-certificate-file-p12-pfx`} className="text-xs">
              Certificate file (.p12 / .pfx)
            </Label>
            <div className="flex items-center gap-2">
              <input
                id={`${uid}-certificate-file-p12-pfx`}
                ref={pfxRef}
                type="file"
                accept=".p12,.pfx"
                onChange={handlePfxSelect}
                aria-label="Certificate file (.p12 / .pfx)"
                className="hidden"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => pfxRef.current?.click()}
              >
                Choose file
              </Button>
              <span className="text-xs text-muted-foreground min-w-0 truncate">
                {pfxFileName || (clientCert?.pfx ? '(loaded)' : 'No file chosen')}
              </span>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-req-pfx-passphrase`} className="text-xs">
              Passphrase (optional)
            </Label>
            <SecretInput
              value={clientCert?.passphrase}
              onChange={handlePassphraseChange}
              storageLabel="Client certificate passphrase"
            />
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-certificate-pem-crt`} className="text-xs">
              Certificate (.pem / .crt)
            </Label>
            <div className="flex items-center gap-2">
              <input
                id={`${uid}-certificate-pem-crt`}
                ref={pemCertRef}
                type="file"
                accept=".pem,.crt"
                onChange={handlePemCertSelect}
                aria-label="Certificate (.pem / .crt)"
                className="hidden"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => pemCertRef.current?.click()}
              >
                Choose file
              </Button>
              <span className="text-xs text-muted-foreground min-w-0 truncate">
                {pemCertFileName || (clientCert?.cert ? '(loaded)' : 'No file chosen')}
              </span>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-private-key-pem-key`} className="text-xs">
              Private key (.pem / .key)
            </Label>
            <div className="flex items-center gap-2">
              <input
                id={`${uid}-private-key-pem-key`}
                ref={pemKeyRef}
                type="file"
                accept=".pem,.key"
                onChange={handlePemKeySelect}
                aria-label="Private key (.pem / .key)"
                className="hidden"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => pemKeyRef.current?.click()}
              >
                Choose file
              </Button>
              <span className="text-xs text-muted-foreground min-w-0 truncate">
                {pemKeyFileName || (clientCert?.key ? '(loaded)' : 'No file chosen')}
              </span>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-req-pem-passphrase`} className="text-xs">
              Passphrase (optional)
            </Label>
            <SecretInput
              value={clientCert?.passphrase}
              onChange={handlePassphraseChange}
              storageLabel="Client certificate passphrase"
            />
          </div>
        </div>
      )}

      {certFormat === 'pem' && Boolean(clientCert?.cert) !== Boolean(clientCert?.key) && (
        <p className="text-xs text-warning flex items-start gap-1.5">
          <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" aria-hidden />
          <span>
            Add both the certificate and its private key. Until then this certificate isn&rsquo;t
            sent.
          </span>
        </p>
      )}

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="text-xs text-destructive border-destructive/30 hover:bg-destructive/10"
        onClick={() => resetCert(undefined)}
      >
        Clear certificate
      </Button>
    </div>
  );
}
