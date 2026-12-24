import { isExternalSecretRef, isSecretHandle } from '@shared/secrets/secret-ref';
import { Trash2 } from 'lucide-react';
import { useId } from 'react';
import { VariableInput } from '@/components/shared/VariableInput';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Floater } from '@/components/ui/spatial';
import { Switch } from '@/components/ui/switch';
import { TabsContent } from '@/components/ui/tabs';
import SecretInput from '@/features/auth/components/SecretInput';
import { isKeyPress } from '@/lib/shared/ime';
import type { KafkaConnectionFormController } from '../hooks/useKafkaConnection';
import { registryTransportWarning } from '../lib/registryTransport';
import type { KafkaConnection, KafkaSecurityProtocol } from '../store/useKafkaStore';
import { KAFKA_SECRET_SENTINEL } from '../store/useKafkaStore';
import { KafkaSaslFields } from './KafkaSaslFields';
import { KAFKA_BROKER_FIELD_ID } from './shared';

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
  controller: KafkaConnectionFormController;
}

/** Desktop-only connection settings, separated from the Kafka message client. */
export function KafkaConnectionForm({ connection, controller }: KafkaConnectionFormProps) {
  const {
    updateConnection,
    updateAuth,
    brokerDraft,
    setBrokerDraft,
    tlsPassphraseDraft,
    setTlsPassphraseDraft,
    registryPasswordDraft,
    setRegistryPasswordDraft,
    registryTokenDraft,
    setRegistryTokenDraft,
    patchRegistry,
    addBroker,
    removeBroker,
    pickTlsFile,
    setSecurityProtocol,
  } = controller;
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const registryWarning = connection.registry
    ? registryTransportWarning(connection.registry)
    : null;

  return (
    <TabsContent value="connection" className="m-0 flex min-h-0 flex-1 flex-col">
      <Floater radius="panel" className="relative min-h-0 overflow-auto p-3 space-y-3">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={fid('name')} className="text-xs sp-label">
              Connection name
            </Label>
            <Input
              id={fid('name')}
              value={connection.name}
              onChange={(event) => updateConnection(connection.id, { name: event.target.value })}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={fid('client-id')} className="text-xs sp-label">
              Client ID
            </Label>
            <Input
              id={fid('client-id')}
              value={connection.clientId}
              onChange={(event) =>
                updateConnection(connection.id, { clientId: event.target.value })
              }
              className="h-8 text-xs"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor={KAFKA_BROKER_FIELD_ID} className="text-xs sp-label">
            Bootstrap brokers
          </Label>
          <div className="flex flex-wrap gap-1">
            {connection.bootstrapBrokers.map((broker, index) => (
              <Badge key={`${broker}-${index}`} variant="secondary" className="gap-1 font-mono">
                {broker}
                <button
                  type="button"
                  onClick={() => removeBroker(index)}
                  aria-label={`Remove broker ${broker}`}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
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
              className="h-8 text-xs font-mono"
            />
            <Button size="sm" variant="secondary" onClick={addBroker}>
              Add
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor={fid('security')} className="text-xs sp-label">
            Security protocol
          </Label>
          <Select
            value={connection.auth.securityProtocol}
            onValueChange={(value) => setSecurityProtocol(value as KafkaSecurityProtocol)}
          >
            <SelectTrigger id={fid('security')} className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SECURITY_PROTOCOLS.map((protocol) => (
                <SelectItem key={protocol} value={protocol}>
                  {protocol}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {(connection.auth.securityProtocol === 'SASL_PLAINTEXT' ||
          connection.auth.securityProtocol === 'SASL_SSL') &&
          connection.auth.sasl && (
            <KafkaSaslFields
              connection={connection}
              sasl={connection.auth.sasl}
              controller={controller}
            />
          )}

        {(connection.auth.securityProtocol === 'SASL_SSL' ||
          connection.auth.securityProtocol === 'SSL') && (
          <fieldset className="space-y-2 rounded-sp-card border border-sp-line bg-sp-surface p-3 [&>legend+*]:clear-both">
            <legend className="sp-label float-left mb-2 w-full text-xs">TLS</legend>
            {(['caPath', 'certPath', 'keyPath'] as const).map((field) => (
              <div key={field} className="flex gap-2">
                <Input
                  aria-label={TLS_FILE_LABELS[field]}
                  value={connection.auth.tls?.[field] ?? ''}
                  readOnly
                  placeholder={field}
                  className="h-8 text-xs font-mono"
                />
                <Button size="sm" variant="secondary" onClick={() => pickTlsFile(field)}>
                  Browse
                </Button>
              </div>
            ))}
            <Input
              type="password"
              aria-label="Key passphrase"
              value={tlsPassphraseDraft}
              onChange={(event) => setTlsPassphraseDraft(event.target.value)}
              placeholder={
                connection.auth.tls?.passphrase === KAFKA_SECRET_SENTINEL
                  ? 'Key passphrase (stored — leave blank to keep)'
                  : 'Key passphrase (optional)'
              }
              className="h-8 text-xs font-mono"
            />
            <div className="flex items-center gap-2">
              <Switch
                id={fid('verify-cert')}
                checked={connection.auth.tls?.rejectUnauthorized !== false}
                onCheckedChange={(checked) =>
                  updateAuth(connection.id, {
                    ...connection.auth,
                    tls: { ...(connection.auth.tls ?? {}), rejectUnauthorized: checked },
                  })
                }
              />
              <Label htmlFor={fid('verify-cert')} className="text-xs">
                Verify server certificate
              </Label>
            </div>
          </fieldset>
        )}

        <div className="space-y-2 rounded-sp-card border border-sp-line bg-sp-surface p-3">
          <div className="flex items-center justify-between">
            <Label htmlFor={fid('registry')} className="text-xs sp-label">
              Schema Registry
            </Label>
            <Switch
              id={fid('registry')}
              checked={!!connection.registry}
              onCheckedChange={(checked) =>
                updateConnection(connection.id, {
                  registry: checked ? (connection.registry ?? { url: '' }) : undefined,
                })
              }
            />
          </div>
          {connection.registry && (
            <>
              <Input
                aria-label="Schema Registry URL"
                value={connection.registry.url}
                onChange={(event) => patchRegistry({ url: event.target.value })}
                placeholder="https://schema-registry:8081"
                className="h-8 text-xs font-mono"
              />
              <Select
                value={connection.registry.authType ?? 'basic'}
                onValueChange={(value) => patchRegistry({ authType: value as 'basic' | 'bearer' })}
              >
                <SelectTrigger aria-label="Schema Registry auth" className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="basic">HTTP Basic</SelectItem>
                  <SelectItem value="bearer">Bearer token</SelectItem>
                </SelectContent>
              </Select>
              {connection.registry.authType === 'bearer' ? (
                <SecretInput
                  id="kafka-registry-bearer"
                  value={
                    isSecretHandle(connection.registry.bearerToken) ||
                    isExternalSecretRef(connection.registry.bearerToken)
                      ? connection.registry.bearerToken
                      : registryTokenDraft
                  }
                  onChange={(next) => {
                    if (isSecretHandle(next) || isExternalSecretRef(next)) {
                      patchRegistry({ bearerToken: next });
                      setRegistryTokenDraft('');
                      return;
                    }
                    setRegistryTokenDraft(typeof next === 'string' ? next : next.value);
                    const stored = connection.registry!.bearerToken;
                    if (isSecretHandle(stored) || isExternalSecretRef(stored)) {
                      patchRegistry({ bearerToken: undefined });
                    }
                  }}
                  placeholder={
                    connection.registry.bearerToken === KAFKA_SECRET_SENTINEL
                      ? 'Token (stored — leave blank to keep)'
                      : 'Bearer token'
                  }
                  storageLabel={`${connection.name} / schema registry token`}
                  scope="kafka"
                  className="text-xs"
                />
              ) : (
                <>
                  <Input
                    aria-label="Schema Registry username"
                    value={connection.registry.auth?.username ?? ''}
                    onChange={(event) =>
                      patchRegistry({
                        auth: {
                          ...(connection.registry!.auth ?? {}),
                          username: event.target.value,
                        },
                      })
                    }
                    placeholder="Username (optional)"
                    className="h-8 text-xs font-mono"
                  />
                  <Input
                    type="password"
                    aria-label="Schema Registry password"
                    value={registryPasswordDraft}
                    onChange={(event) => setRegistryPasswordDraft(event.target.value)}
                    placeholder={
                      connection.registry.auth?.password === KAFKA_SECRET_SENTINEL
                        ? 'Password (stored — leave blank to keep)'
                        : 'Password (optional)'
                    }
                    className="h-8 text-xs font-mono"
                  />
                </>
              )}
              {registryWarning && (
                <p role="alert" className="text-xs text-warning">
                  {registryWarning}
                </p>
              )}
              <p className="text-sp-11 text-sp-muted">
                Decodes Avro / Protobuf / JSON messages on consume and enables subject-based
                produce. HTTPS honours Settings → Certificates (custom CA, client certificate) and
                the TLS verification setting for the registry host. Credentials are resolved when
                you connect — reconnect after rotating a stored token.
              </p>
            </>
          )}
        </div>
      </Floater>
    </TabsContent>
  );
}
