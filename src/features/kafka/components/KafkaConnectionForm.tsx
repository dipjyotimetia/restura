import { isExternalSecretRef, isSecretHandle } from '@shared/secrets/secret-ref';
import { useId } from 'react';
import {
  OPTION_GRID,
  OptionField,
  OptionSection,
  OptionsPane,
  OptionToggle,
} from '@/components/shared/StreamSplit';
import { VariableInput } from '@/components/shared/VariableInput';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import SecretInput from '@/features/auth/components/SecretInput';
import { isKeyPress } from '@/lib/shared/ime';
import type { KafkaConnectionFormController } from '../hooks/useKafkaConnection';
import { registryTransportWarning } from '../lib/registryTransport';
import type { KafkaConnection, KafkaRegistry, KafkaSecurityProtocol } from '../store/useKafkaStore';
import { KAFKA_SECRET_SENTINEL } from '../store/useKafkaStore';
import { KafkaSaslFields } from './KafkaSaslFields';
import { OptionSelect } from './OptionSelect';
import {
  ChipList,
  FIELD_CLASS,
  KAFKA_BROKER_FIELD_ID,
  LabeledInput,
  STORED_SECRET,
} from './shared';

const TLS_FILE_LABELS = {
  caPath: 'CA certificate file',
  certPath: 'Client certificate file',
  keyPath: 'Client key file',
} as const;

const SECURITY_PROTOCOLS: KafkaSecurityProtocol[] = [
  'PLAINTEXT',
  'SASL_PLAINTEXT',
  'SASL_SSL',
  'SSL',
];

interface KafkaConnectionFormProps {
  connection: KafkaConnection;
  /** Connected or trying to: the options are shown but locked. */
  live: boolean;
  controller: KafkaConnectionFormController;
}

/** Desktop-only connection settings, separated from the Kafka message client. */
export function KafkaConnectionForm({ connection, live, controller }: KafkaConnectionFormProps) {
  const {
    updateConnection,
    updateAuth,
    brokerDraft,
    setBrokerDraft,
    tlsPassphraseDraft,
    setTlsPassphraseDraft,
    addBroker,
    removeBroker,
    pickTlsFile,
    setSecurityProtocol,
  } = controller;
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const { securityProtocol, sasl, tls } = connection.auth;
  const usesSasl = securityProtocol === 'SASL_PLAINTEXT' || securityProtocol === 'SASL_SSL';
  const usesTls = securityProtocol === 'SSL' || securityProtocol === 'SASL_SSL';

  return (
    <OptionsPane>
      {live && <p className="text-sp-12 text-sp-muted">Disconnect to change these options.</p>}
      <fieldset disabled={live} className="contents">
        <OptionField label="Bootstrap brokers" htmlFor={KAFKA_BROKER_FIELD_ID}>
          <ChipList
            items={connection.bootstrapBrokers}
            removeLabel={(broker) => `Remove broker ${broker}`}
            onRemove={removeBroker}
          />
          <div className="flex gap-2">
            <VariableInput
              id={KAFKA_BROKER_FIELD_ID}
              value={brokerDraft}
              onValueChange={setBrokerDraft}
              onKeyDown={(event) => {
                // Prevented while Enter picks a {{variable}} suggestion.
                if (isKeyPress(event, 'Enter') && !event.defaultPrevented) addBroker();
              }}
              variableScope="request"
              placeholder="host:port"
              className={FIELD_CLASS}
            />
            <Button variant="outline" onClick={addBroker} disabled={!brokerDraft.trim()}>
              Add broker
            </Button>
          </div>
        </OptionField>

        <div className={OPTION_GRID}>
          <OptionField label="Security protocol" htmlFor={fid('security')}>
            <OptionSelect<KafkaSecurityProtocol>
              id={fid('security')}
              value={securityProtocol}
              onValueChange={setSecurityProtocol}
              options={SECURITY_PROTOCOLS.map((value) => ({ value, label: value }))}
            />
          </OptionField>
          <LabeledInput
            label="Client ID"
            value={connection.clientId}
            onValueChange={(clientId) => updateConnection(connection.id, { clientId })}
          />
          <LabeledInput
            label="Connection name"
            value={connection.name}
            onValueChange={(name) => updateConnection(connection.id, { name })}
          />
        </div>

        {usesSasl && sasl && (
          <KafkaSaslFields connection={connection} sasl={sasl} controller={controller} />
        )}

        {usesTls && (
          <OptionSection title="TLS">
            <div className={OPTION_GRID}>
              {(['caPath', 'certPath', 'keyPath'] as const).map((field) => (
                <OptionField key={field} label={TLS_FILE_LABELS[field]} htmlFor={fid(field)}>
                  <div className="flex gap-2">
                    <Input
                      id={fid(field)}
                      value={tls?.[field] ?? ''}
                      readOnly
                      className={FIELD_CLASS}
                    />
                    <Button variant="outline" onClick={() => pickTlsFile(field)}>
                      Choose file
                    </Button>
                  </div>
                </OptionField>
              ))}
              <LabeledInput
                label="Key passphrase"
                type="password"
                value={tlsPassphraseDraft}
                onValueChange={setTlsPassphraseDraft}
                placeholder={tls?.passphrase === KAFKA_SECRET_SENTINEL ? STORED_SECRET : undefined}
              />
            </div>
            <OptionToggle
              label="Verify server certificate"
              checked={tls?.rejectUnauthorized !== false}
              onChange={(rejectUnauthorized) =>
                updateAuth(connection.id, {
                  ...connection.auth,
                  tls: { ...(tls ?? {}), rejectUnauthorized },
                })
              }
            />
          </OptionSection>
        )}

        <div className="space-y-2">
          <OptionToggle
            label="Schema Registry"
            help="Decodes Avro, Protobuf and JSON Schema messages, and encodes the ones you produce. HTTPS uses the certificates and the TLS setting from Settings. Reconnect after you rotate a stored token."
            checked={!!connection.registry}
            onChange={(on) =>
              updateConnection(connection.id, {
                registry: on ? (connection.registry ?? { url: '' }) : undefined,
              })
            }
          />
          {connection.registry && (
            <RegistryFields
              connection={connection}
              registry={connection.registry}
              controller={controller}
            />
          )}
        </div>
      </fieldset>
    </OptionsPane>
  );
}

function RegistryFields({
  connection,
  registry,
  controller,
}: {
  connection: KafkaConnection;
  registry: KafkaRegistry;
  controller: KafkaConnectionFormController;
}) {
  const {
    patchRegistry,
    registryPasswordDraft,
    setRegistryPasswordDraft,
    registryTokenDraft,
    setRegistryTokenDraft,
  } = controller;
  const authId = useId();
  const { bearerToken } = registry;
  const hasTokenRef = isSecretHandle(bearerToken) || isExternalSecretRef(bearerToken);
  const warning = registryTransportWarning(registry);

  return (
    <>
      <div className={OPTION_GRID}>
        <LabeledInput
          label="Registry URL"
          value={registry.url}
          onValueChange={(url) => patchRegistry({ url })}
          placeholder="https://schema-registry:8081"
        />
        <OptionField label="Registry auth" htmlFor={authId}>
          <OptionSelect<'basic' | 'bearer'>
            id={authId}
            value={registry.authType ?? 'basic'}
            onValueChange={(authType) => patchRegistry({ authType })}
            options={[
              { value: 'basic', label: 'Username and password' },
              { value: 'bearer', label: 'Bearer token' },
            ]}
          />
        </OptionField>
        {registry.authType === 'bearer' ? (
          <OptionField label="Registry token" htmlFor="kafka-registry-bearer">
            <SecretInput
              id="kafka-registry-bearer"
              value={hasTokenRef ? bearerToken : registryTokenDraft}
              onChange={(next) => {
                if (isSecretHandle(next) || isExternalSecretRef(next)) {
                  patchRegistry({ bearerToken: next });
                  setRegistryTokenDraft('');
                  return;
                }
                setRegistryTokenDraft(typeof next === 'string' ? next : next.value);
                if (hasTokenRef) patchRegistry({ bearerToken: undefined });
              }}
              placeholder={bearerToken === KAFKA_SECRET_SENTINEL ? STORED_SECRET : undefined}
              storageLabel={`${connection.name} / schema registry token`}
              scope="kafka"
              className="text-xs"
            />
          </OptionField>
        ) : (
          <>
            <LabeledInput
              label="Registry username"
              value={registry.auth?.username ?? ''}
              onValueChange={(username) =>
                patchRegistry({ auth: { ...(registry.auth ?? {}), username } })
              }
            />
            <LabeledInput
              label="Registry password"
              type="password"
              value={registryPasswordDraft}
              onValueChange={setRegistryPasswordDraft}
              placeholder={
                registry.auth?.password === KAFKA_SECRET_SENTINEL ? STORED_SECRET : undefined
              }
            />
          </>
        )}
      </div>
      {warning && (
        <p role="alert" className="text-sp-12 text-warning">
          {warning}
        </p>
      )}
    </>
  );
}
