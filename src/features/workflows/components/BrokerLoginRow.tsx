'use client';

import {
  type ArazzoBrokerServer,
  brokerLoginServerProblem,
  isKafkaSaslMechanism,
} from '@shared/arazzo/broker-login';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { HelpTip } from '@/components/ui/spatial';
import { getElectronAPI } from '@/lib/shared/platform';
import type { ArazzoStoredBrokerLogin } from '@/store/useArazzoWorkflowStore';
import { type ArazzoLoginDraft, draftLogin, savedSecretFits } from '../lib/arazzoBrokerLogins';

export type BrokerLoginDraft = Required<ArazzoLoginDraft>;

/** The Kafka mechanisms the form offers; '' is a certificate-only login. */
const KAFKA_MECHANISM_OPTIONS = [
  { value: '', label: 'None (certificate only)' },
  { value: 'PLAIN', label: 'PLAIN' },
  { value: 'SCRAM-SHA-256', label: 'SCRAM-SHA-256' },
  { value: 'SCRAM-SHA-512', label: 'SCRAM-SHA-512' },
  { value: 'OAUTHBEARER', label: 'OAUTHBEARER' },
  { value: 'AWS_MSK_IAM', label: 'AWS MSK IAM' },
] as const;

const TLS_FILES = [
  { field: 'caPath', label: 'CA certificate' },
  { field: 'certPath', label: 'Client certificate' },
  { field: 'keyPath', label: 'Client key' },
] as const;

type TlsField = (typeof TLS_FILES)[number]['field'];

const INPUT =
  'w-full rounded-sp-btn border border-sp-line bg-sp-field focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent px-2.5 py-1.5 text-sp-12';

function initialMechanism(saved: ArazzoStoredBrokerLogin | undefined): string {
  if (!saved) return 'PLAIN';
  return saved.mechanism ?? (saved.username ? 'PLAIN' : '');
}

/** A draft for the form from a saved login (or an empty one). MQTT has no mechanism. */
export function brokerLoginDraft(
  protocol: ArazzoBrokerServer['protocol'],
  saved: ArazzoStoredBrokerLogin | undefined
): BrokerLoginDraft {
  return {
    username: saved?.username ?? '',
    mechanism: protocol === 'kafka' ? initialMechanism(saved) : '',
    password: '',
    region: saved?.region ?? '',
    profile: saved?.profile ?? '',
    caPath: saved?.tls?.caPath ?? '',
    certPath: saved?.tls?.certPath ?? '',
    keyPath: saved?.tls?.keyPath ?? '',
    tlsPassphrase: '',
  };
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <label className="block" htmlFor={id}>
      <span className="mb-1 block text-xs">{label}</span>
      {children}
    </label>
  );
}

export interface BrokerLoginRowProps {
  server: ArazzoBrokerServer;
  /** The server is declared with a TLS protocol (`kafkas:` / `mqtts:`). */
  secure: boolean;
  draft: BrokerLoginDraft;
  saved: ArazzoStoredBrokerLogin | undefined;
  busy: boolean;
  onChange: (patch: Partial<BrokerLoginDraft>) => void;
  onSave: () => void;
  onRemove: () => void;
}

/** One broker server of the Broker logins dialog. */
export function BrokerLoginRow({
  server,
  secure,
  draft,
  saved,
  busy,
  onChange,
  onSave,
  onRemove,
}: BrokerLoginRowProps) {
  const id = `arazzo-login-${server.key}`;
  const kafka = server.protocol === 'kafka';
  const { mechanism } = draft;
  const usesPassword = !kafka || isKafkaSaslMechanism(mechanism);
  const usesToken = mechanism === 'OAUTHBEARER';
  const usesAws = mechanism === 'AWS_MSK_IAM';
  const serverProblem = brokerLoginServerProblem(draftLogin(server.protocol, draft), {
    protocol: server.protocol,
    secure,
    host: server.host,
  });

  const browse = async (field: TlsField) => {
    const api = getElectronAPI();
    if (!api) return;
    const result = await api.dialog.openFile({
      filters: [
        { name: 'PEM or KEY', extensions: ['pem', 'crt', 'cer', 'key'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    const path = result.filePaths[0];
    if (!result.canceled && path) onChange({ [field]: path });
  };

  return (
    <li className="space-y-2 rounded-sp-card bg-sp-surface-lo p-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="font-medium">{server.key}</h3>
        <span className="text-xs text-muted-foreground">{kafka ? 'Kafka' : 'MQTT'}</span>
        <code className="text-xs text-muted-foreground">{server.host}</code>
        {server.requiresAuth && !saved && (
          <span className="ml-auto text-xs text-warning">Login required</span>
        )}
      </div>
      <div className="grid grid-cols-3 max-sm:grid-cols-1 gap-2">
        {kafka ? (
          <Field id={`${id}-mechanism`} label="SASL mechanism">
            <select
              id={`${id}-mechanism`}
              className={INPUT}
              value={draft.mechanism}
              onChange={(event) => onChange({ mechanism: event.target.value })}
            >
              {KAFKA_MECHANISM_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {usesPassword ? (
          <Field id={`${id}-user`} label="User name">
            <input
              id={`${id}-user`}
              className={INPUT}
              autoComplete="off"
              value={draft.username}
              onChange={(event) => onChange({ username: event.target.value })}
            />
          </Field>
        ) : null}
        {usesPassword || usesToken ? (
          <Field id={`${id}-password`} label={usesToken ? 'OAuth token' : 'Password'}>
            <input
              id={`${id}-password`}
              type="password"
              className={INPUT}
              autoComplete="new-password"
              placeholder={
                saved &&
                savedSecretFits(saved, { mechanism: usesToken ? 'OAUTHBEARER' : undefined })
                  ? 'Saved'
                  : ''
              }
              value={draft.password}
              onChange={(event) => onChange({ password: event.target.value })}
            />
          </Field>
        ) : null}
        {usesAws ? (
          <>
            <Field id={`${id}-region`} label="AWS region">
              <input
                id={`${id}-region`}
                className={INPUT}
                autoComplete="off"
                placeholder="eu-west-1"
                value={draft.region}
                onChange={(event) => onChange({ region: event.target.value })}
              />
            </Field>
            <Field id={`${id}-profile`} label="AWS profile">
              <input
                id={`${id}-profile`}
                className={INPUT}
                autoComplete="off"
                placeholder="default"
                value={draft.profile}
                onChange={(event) => onChange({ profile: event.target.value })}
              />
            </Field>
          </>
        ) : null}
      </div>
      {secure ? (
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">TLS (optional)</legend>
          {TLS_FILES.map(({ field, label }) => (
            <div key={field} className="flex items-end gap-2">
              <div className="flex-1">
                <Field id={`${id}-${field}`} label={label}>
                  <input
                    id={`${id}-${field}`}
                    className={INPUT}
                    autoComplete="off"
                    placeholder="Path to a PEM file"
                    value={draft[field]}
                    onChange={(event) => onChange({ [field]: event.target.value })}
                  />
                </Field>
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={`Browse for the ${label.toLowerCase()}`}
                onClick={() => void browse(field)}
              >
                Browse
              </Button>
            </div>
          ))}
          <Field id={`${id}-passphrase`} label="Key passphrase">
            <input
              id={`${id}-passphrase`}
              type="password"
              className={INPUT}
              autoComplete="new-password"
              placeholder={saved?.hasTlsPassphrase ? 'Saved' : ''}
              value={draft.tlsPassphrase}
              onChange={(event) => onChange({ tlsPassphrase: event.target.value })}
            />
          </Field>
        </fieldset>
      ) : null}
      {serverProblem ? (
        <p className="text-xs text-destructive" role="alert">
          {serverProblem}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <div className="mr-auto flex items-center gap-1 text-xs text-muted-foreground">
          {!secure && (
            <>
              No client certificate
              <HelpTip label={`client certificates for ${server.key}`}>
                Client certificates need a TLS server. Use the AsyncAPI protocol{' '}
                {kafka ? 'kafka-secure' : 'mqtts or secure-mqtt'}.
              </HelpTip>
            </>
          )}
        </div>
        {saved ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={onRemove}>
            Remove login
          </Button>
        ) : null}
        <Button variant="outline" size="sm" disabled={busy} onClick={onSave}>
          Save login
        </Button>
      </div>
    </li>
  );
}
