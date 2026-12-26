import { useId } from 'react';
import { OPTION_GRID, OptionField, OptionToggle } from '@/components/shared/StreamSplit';
import type { KafkaConnectionFormController } from '../hooks/useKafkaConnection';
import { type KafkaHandleSecretField, kafkaSaslPreflightError } from '../lib/kafkaSaslSecrets';
import type {
  KafkaConnection,
  KafkaSasl,
  KafkaSaslMechanism,
  KafkaSecretHandle,
} from '../store/useKafkaStore';
import {
  defaultKafkaSasl,
  isKafkaPasswordSasl,
  isKafkaStaticOAuthSasl,
  KAFKA_SECRET_SENTINEL,
} from '../store/useKafkaStore';
import { OptionSelect } from './OptionSelect';
import { LabeledInput, STORED_SECRET } from './shared';

const SASL_MECHANISMS: ReadonlyArray<{ value: KafkaSaslMechanism; label: string }> = [
  { value: 'PLAIN', label: 'PLAIN' },
  { value: 'SCRAM-SHA-256', label: 'SCRAM-SHA-256' },
  { value: 'SCRAM-SHA-512', label: 'SCRAM-SHA-512' },
  { value: 'OAUTHBEARER', label: 'OAUTHBEARER' },
  { value: 'AWS_MSK_IAM', label: 'AWS MSK IAM' },
];

// The authenticator exists in main, but nobody has run it against a
// Kerberos-enabled broker, so it is listed only for a connection that has it.
const GSSAPI_OPTION = { value: 'GSSAPI', label: 'GSSAPI (Kerberos)' } as const;

type SaslFieldsController = Pick<
  KafkaConnectionFormController,
  | 'updateAuth'
  | 'replaceSasl'
  | 'saslPasswordDraft'
  | 'setSaslPasswordDraft'
  | 'secretDrafts'
  | 'setSecretDraft'
>;

interface KafkaSaslFieldsProps {
  connection: KafkaConnection;
  sasl: KafkaSasl;
  controller: SaslFieldsController;
}

/** Mechanism picker + per-mechanism SASL fields for the Kafka connection form. */
export function KafkaSaslFields({ connection, sasl, controller }: KafkaSaslFieldsProps) {
  const {
    updateAuth,
    replaceSasl,
    saslPasswordDraft,
    setSaslPasswordDraft,
    secretDrafts,
    setSecretDraft,
  } = controller;
  /** Field edits within the same mechanism keep drafts and handles. */
  const setSasl = (next: KafkaSasl): void =>
    updateAuth(connection.id, { ...connection.auth, sasl: next });
  const preflight = kafkaSaslPreflightError(
    sasl,
    connection.auth.securityProtocol,
    connection.bootstrapBrokers
  );

  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;

  const secretField = (
    label: string,
    field: KafkaHandleSecretField,
    stored: KafkaSecretHandle | undefined
  ) => (
    <LabeledInput
      label={label}
      type="password"
      value={secretDrafts[field] ?? ''}
      onValueChange={(value) => setSecretDraft(field, value)}
      placeholder={stored ? STORED_SECRET : undefined}
    />
  );
  /** The password or token that the connection form drafts. */
  const saslSecretField = (label: string, isStored: boolean) => (
    <LabeledInput
      label={label}
      type="password"
      value={saslPasswordDraft}
      onValueChange={setSaslPasswordDraft}
      placeholder={isStored ? STORED_SECRET : undefined}
    />
  );

  return (
    <div className="space-y-2">
      <div className={OPTION_GRID}>
        <OptionField label="SASL mechanism" htmlFor={fid('mechanism')}>
          <OptionSelect<KafkaSaslMechanism>
            id={fid('mechanism')}
            value={sasl.mechanism}
            onValueChange={(mechanism) => replaceSasl(defaultKafkaSasl(mechanism))}
            options={
              sasl.mechanism === 'GSSAPI' ? [...SASL_MECHANISMS, GSSAPI_OPTION] : SASL_MECHANISMS
            }
          />
        </OptionField>

        {isKafkaPasswordSasl(sasl) && (
          <>
            <LabeledInput
              label="Username"
              value={sasl.username}
              onValueChange={(username) => setSasl({ ...sasl, username })}
            />
            {saslSecretField('Password', sasl.password === KAFKA_SECRET_SENTINEL)}
          </>
        )}

        {sasl.mechanism === 'OAUTHBEARER' && (
          <OptionField
            label="Token source"
            htmlFor={fid('token-source')}
            help={
              sasl.mode === 'client-credentials'
                ? 'The desktop app gets the token over https and refreshes it before it expires.'
                : undefined
            }
          >
            <OptionSelect<'static' | 'client-credentials'>
              id={fid('token-source')}
              value={sasl.mode ?? 'static'}
              onValueChange={(mode) =>
                replaceSasl(
                  mode === 'client-credentials'
                    ? {
                        mechanism: 'OAUTHBEARER',
                        mode: 'client-credentials',
                        tokenEndpoint: '',
                        clientId: '',
                      }
                    : defaultKafkaSasl('OAUTHBEARER')
                )
              }
              options={[
                { value: 'static', label: 'Static token' },
                { value: 'client-credentials', label: 'Client credentials' },
              ]}
            />
          </OptionField>
        )}

        {isKafkaStaticOAuthSasl(sasl) &&
          saslSecretField('Bearer token', sasl.token === KAFKA_SECRET_SENTINEL)}

        {sasl.mechanism === 'OAUTHBEARER' && sasl.mode === 'client-credentials' && (
          <>
            <LabeledInput
              label="Token endpoint"
              value={sasl.tokenEndpoint}
              onValueChange={(tokenEndpoint) => setSasl({ ...sasl, tokenEndpoint })}
              placeholder="https://idp.example.com/oauth2/token"
            />
            <LabeledInput
              label="OAuth client ID"
              value={sasl.clientId}
              onValueChange={(clientId) => setSasl({ ...sasl, clientId })}
            />
            {secretField('Client secret', 'oauthClientSecret', sasl.clientSecret)}
            <LabeledInput
              label="Scope"
              value={sasl.scope ?? ''}
              onValueChange={(scope) => setSasl({ ...sasl, scope })}
            />
          </>
        )}

        {sasl.mechanism === 'GSSAPI' && (
          <>
            <LabeledInput
              label="Kerberos service name"
              value={sasl.serviceName ?? ''}
              onValueChange={(serviceName) => setSasl({ ...sasl, serviceName })}
              placeholder="kafka"
            />
            <LabeledInput
              label="Client principal"
              value={sasl.principal ?? ''}
              onValueChange={(principal) => setSasl({ ...sasl, principal })}
              placeholder="alice@EXAMPLE.COM"
            />
          </>
        )}

        {sasl.mechanism === 'AWS_MSK_IAM' && (
          <>
            <LabeledInput
              label="AWS region"
              value={sasl.region}
              onValueChange={(region) => setSasl({ ...sasl, region })}
              placeholder="us-east-1"
            />
            <OptionField label="AWS credentials" htmlFor={fid('aws-source')}>
              <OptionSelect<'static' | 'profile'>
                id={fid('aws-source')}
                value={sasl.credentialSource}
                onValueChange={(credentialSource) =>
                  // Switching source drops the other source's key id, profile and
                  // stored secret handles.
                  replaceSasl({
                    mechanism: 'AWS_MSK_IAM',
                    region: sasl.region,
                    credentialSource,
                    ...(sasl.allowNonAwsBrokerHosts ? { allowNonAwsBrokerHosts: true } : {}),
                  })
                }
                options={[
                  { value: 'static', label: 'Access keys' },
                  { value: 'profile', label: 'AWS profile' },
                ]}
              />
            </OptionField>
            {sasl.credentialSource === 'profile' ? (
              <LabeledInput
                label="Profile name"
                help="A profile from ~/.aws/config."
                value={sasl.profile ?? ''}
                onValueChange={(profile) => setSasl({ ...sasl, profile })}
              />
            ) : (
              <>
                <LabeledInput
                  label="Access key ID"
                  value={sasl.accessKeyId ?? ''}
                  onValueChange={(accessKeyId) => setSasl({ ...sasl, accessKeyId })}
                />
                {secretField('Secret access key', 'awsSecretAccessKey', sasl.secretAccessKey)}
                {secretField('Session token', 'awsSessionToken', sasl.sessionToken)}
              </>
            )}
          </>
        )}
      </div>

      {sasl.mechanism === 'GSSAPI' && (
        <p className="text-sp-12 text-warning">
          GSSAPI has not been tested in this build of Restura, so connections may fail.
        </p>
      )}

      {sasl.mechanism === 'AWS_MSK_IAM' && (
        <>
          <OptionToggle
            label="Allow non-AWS broker hostnames"
            help="For PrivateLink or custom DNS."
            checked={sasl.allowNonAwsBrokerHosts === true}
            onChange={(on) => setSasl({ ...sasl, allowNonAwsBrokerHosts: on ? true : undefined })}
          />
          {sasl.allowNonAwsBrokerHosts === true && (
            <p className="text-sp-12 text-warning" role="note">
              The signed AWS token for these credentials will be sent to every bootstrap broker.
              Only enable this for brokers you control.
            </p>
          )}
        </>
      )}

      {preflight && (
        <p className="text-sp-12 text-danger" role="alert">
          {preflight}
        </p>
      )}
    </div>
  );
}
