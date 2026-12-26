import { useId } from 'react';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import {
  OPTION_GRID,
  OptionField,
  OptionSection,
  OptionsPane,
  OptionToggle,
} from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { HelpTip } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import type {
  MqttConnection,
  MqttConnectProperties,
  MqttLwt,
  MqttProtocolVersion,
  MqttTls,
  MqttWillProperties,
} from '@/features/mqtt/store/useMqttStore';
import { MQTT_SECRET_SENTINEL } from '@/features/mqtt/store/useMqttStore';
import { UserPropertiesField } from './MqttUserPropertiesField';
import { FIELD_CLASS, NumberField, QosField, TextField } from './mqttUi';

type ConnectionPatch = Partial<
  Omit<MqttConnection, 'id' | 'createdAt' | 'messages' | 'subscriptions'>
>;
type TlsFileField = 'caPath' | 'certPath' | 'keyPath';

const TLS_FILE_LABELS: Record<TlsFileField, string> = {
  caPath: 'CA certificate file',
  certPath: 'Client certificate file',
  keyPath: 'Client key file',
};

/** What an empty password field means once a password is in the keychain. */
const STORED = 'Stored. Leave blank to keep it.';

/** How much is set beyond a plain connection, for the Options button. */
export function mqttOptionsCount({ username, password, tls, lwt }: MqttConnection): number {
  return [
    username,
    password,
    tls?.caPath || tls?.certPath || tls?.keyPath || tls?.rejectUnauthorized === false,
    lwt,
  ].filter(Boolean).length;
}

interface MqttConnectionFormProps {
  connection: MqttConnection;
  /** Connected or trying to: the options are shown but locked. */
  live?: boolean;
  passwordDraft: string;
  passphraseDraft: string;
  onPasswordDraftChange: (value: string) => void;
  onPassphraseDraftChange: (value: string) => void;
  onPickTlsFile: (field: TlsFileField) => void;
  onUpdateConnection: (patch: ConnectionPatch) => void;
  onUpdateLwt: (lwt: MqttLwt | undefined) => void;
  onUpdateTls: (tls: MqttTls | undefined) => void;
  /** Store (non-empty) or clear (empty) the enhanced-auth data as a secret handle. */
  onAuthDataCommit?: (value: string) => void;
}

/** Desktop MQTT connection settings. Secret persistence and IPC remain owned by MqttClient. */
export function MqttConnectionForm({
  connection,
  live = false,
  passwordDraft,
  passphraseDraft,
  onPasswordDraftChange,
  onPassphraseDraftChange,
  onPickTlsFile,
  onUpdateConnection,
  onUpdateLwt,
  onUpdateTls,
  onAuthDataCommit,
}: MqttConnectionFormProps) {
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const isTls = /^(mqtts|wss):\/\//i.test(connection.brokerUrl);
  const isV5 = connection.protocolVersion === 5;
  const connectProps = connection.connectProperties ?? {};
  const authDataStored = connectProps.authenticationData === MQTT_SECRET_SENTINEL;
  const patchConnectProps = (patch: Partial<MqttConnectProperties>): void =>
    onUpdateConnection({ connectProperties: { ...connectProps, ...patch } });
  const patchWillProps = (patch: Partial<MqttWillProperties>): void => {
    if (!connection.lwt) return;
    onUpdateLwt({
      ...connection.lwt,
      properties: { ...(connection.lwt.properties ?? {}), ...patch },
    });
  };

  return (
    <OptionsPane>
      {live && <p className="text-sp-12 text-sp-muted">Disconnect to change these options.</p>}
      <fieldset disabled={live} className="contents">
        <div className={OPTION_GRID}>
          <OptionField label="MQTT version" htmlFor={fid('version')}>
            <Select
              value={String(connection.protocolVersion)}
              onValueChange={(value) =>
                onUpdateConnection({ protocolVersion: Number(value) as MqttProtocolVersion })
              }
            >
              <SelectTrigger id={fid('version')} className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="5">5.0</SelectItem>
                <SelectItem value="4">3.1.1</SelectItem>
              </SelectContent>
            </Select>
          </OptionField>
          <OptionField label="Client ID" htmlFor={fid('client-id')}>
            <Input
              id={fid('client-id')}
              value={connection.clientId}
              onChange={(event) => onUpdateConnection({ clientId: event.target.value })}
              placeholder={
                connection.assignedClientId ??
                (isV5 && connection.cleanStart ? 'Assigned by the broker' : undefined)
              }
              className={FIELD_CLASS}
            />
          </OptionField>
          <OptionField label="Username" htmlFor={fid('username')}>
            <Input
              id={fid('username')}
              value={connection.username ?? ''}
              onChange={(event) =>
                onUpdateConnection({ username: event.target.value || undefined })
              }
              className={FIELD_CLASS}
            />
          </OptionField>
          <OptionField label="Password" htmlFor={fid('password')}>
            <Input
              id={fid('password')}
              type="password"
              value={passwordDraft}
              onChange={(event) => onPasswordDraftChange(event.target.value)}
              placeholder={connection.password === MQTT_SECRET_SENTINEL ? STORED : undefined}
              className={FIELD_CLASS}
            />
          </OptionField>
        </div>

        <div>
          <OptionToggle
            label="Auto-reconnect"
            checked={connection.autoReconnect}
            onChange={(autoReconnect) => onUpdateConnection({ autoReconnect })}
          />
          <OptionToggle
            label={isV5 ? 'Clean start' : 'Clean session'}
            help="On: the broker forgets this client's subscriptions and queued messages from earlier sessions."
            checked={connection.cleanStart}
            onChange={(cleanStart) => onUpdateConnection({ cleanStart })}
          />
        </div>

        {isTls && (
          <OptionSection
            title="TLS"
            aside={
              <HelpTip label="TLS files">
                The desktop app reads these files when it connects. Their contents are never shown
                or stored here.
              </HelpTip>
            }
          >
            <div className={OPTION_GRID}>
              {(['caPath', 'certPath', 'keyPath'] as const).map((field) => (
                <OptionField key={field} label={TLS_FILE_LABELS[field]} htmlFor={fid(field)}>
                  <div className="flex gap-2">
                    <Input
                      id={fid(field)}
                      value={connection.tls?.[field] ?? ''}
                      readOnly
                      className={FIELD_CLASS}
                    />
                    <Button variant="outline" onClick={() => onPickTlsFile(field)}>
                      Choose file
                    </Button>
                  </div>
                </OptionField>
              ))}
              <OptionField label="Key passphrase" htmlFor={fid('passphrase')}>
                <Input
                  id={fid('passphrase')}
                  type="password"
                  value={passphraseDraft}
                  onChange={(event) => onPassphraseDraftChange(event.target.value)}
                  placeholder={
                    connection.tls?.passphrase === MQTT_SECRET_SENTINEL ? STORED : undefined
                  }
                  className={FIELD_CLASS}
                />
              </OptionField>
            </div>
            <OptionToggle
              label="Verify server certificate"
              checked={connection.tls?.rejectUnauthorized !== false}
              onChange={(rejectUnauthorized) =>
                onUpdateTls({ ...(connection.tls ?? {}), rejectUnauthorized })
              }
            />
          </OptionSection>
        )}

        <div className="space-y-2">
          <OptionToggle
            label="Last will"
            help="The broker publishes this message if the client disconnects without saying so."
            checked={connection.lwt !== undefined}
            onChange={(on) =>
              onUpdateLwt(on ? { topic: '', payload: '', qos: 0, retain: false } : undefined)
            }
          />
          {connection.lwt && (
            <LastWillFields
              lwt={connection.lwt}
              isV5={isV5}
              onChange={onUpdateLwt}
              onPatchProperties={patchWillProps}
            />
          )}
        </div>

        <details>
          <summary className="cursor-pointer sp-label">Advanced</summary>
          <div className="space-y-3 pt-3">
            <div className={OPTION_GRID}>
              <OptionField label="Connection name" htmlFor={fid('name')}>
                <Input
                  id={fid('name')}
                  value={connection.name}
                  onChange={(event) => onUpdateConnection({ name: event.target.value })}
                  className="h-8 text-xs"
                />
              </OptionField>
              <OptionField label="Keepalive (seconds)" htmlFor={fid('keepalive')}>
                <DraftNumberInput
                  id={fid('keepalive')}
                  value={connection.keepalive}
                  toSaved={(keepalive) => keepalive}
                  onValueChange={(keepalive) => onUpdateConnection({ keepalive })}
                  className={FIELD_CLASS}
                />
              </OptionField>
              <OptionField label="Connect timeout (ms)" htmlFor={fid('timeout')}>
                <DraftNumberInput
                  id={fid('timeout')}
                  value={connection.connectTimeout}
                  toSaved={(ms) => ms || undefined}
                  onValueChange={(connectTimeout) => onUpdateConnection({ connectTimeout })}
                  className={FIELD_CLASS}
                />
              </OptionField>
              {isV5 && (
                <>
                  <NumberField
                    label="Session expiry (seconds)"
                    value={connection.sessionExpiryInterval}
                    onChange={(sessionExpiryInterval) =>
                      onUpdateConnection({ sessionExpiryInterval })
                    }
                  />
                  <NumberField
                    label="Receive maximum"
                    value={connectProps.receiveMaximum}
                    onChange={(receiveMaximum) => patchConnectProps({ receiveMaximum })}
                  />
                  <NumberField
                    label="Max packet size"
                    value={connectProps.maximumPacketSize}
                    onChange={(maximumPacketSize) => patchConnectProps({ maximumPacketSize })}
                  />
                  <NumberField
                    label="Topic alias max"
                    value={connectProps.topicAliasMaximum}
                    onChange={(topicAliasMaximum) => patchConnectProps({ topicAliasMaximum })}
                  />
                  <TextField
                    label="Auth method"
                    value={connectProps.authenticationMethod}
                    onChange={(authenticationMethod) => patchConnectProps({ authenticationMethod })}
                    placeholder="SCRAM-SHA-1"
                  />
                  <OptionField label="Auth data" htmlFor={fid('auth-data')}>
                    <Input
                      id={fid('auth-data')}
                      type="password"
                      defaultValue=""
                      onBlur={(event) => {
                        if (event.target.value) {
                          onAuthDataCommit?.(event.target.value);
                          event.target.value = '';
                        }
                      }}
                      placeholder={authDataStored ? STORED : undefined}
                      className={FIELD_CLASS}
                    />
                  </OptionField>
                </>
              )}
            </div>
            {isV5 && (
              <>
                {authDataStored && (
                  <Button variant="outline" size="sm" onClick={() => onAuthDataCommit?.('')}>
                    Clear stored auth data
                  </Button>
                )}
                <div>
                  <OptionToggle
                    label="Request response information"
                    checked={connectProps.requestResponseInformation === true}
                    onChange={(on) =>
                      patchConnectProps({ requestResponseInformation: on || undefined })
                    }
                  />
                  <OptionToggle
                    label="Request problem information"
                    checked={connectProps.requestProblemInformation !== false}
                    onChange={(on) =>
                      patchConnectProps({ requestProblemInformation: on ? undefined : false })
                    }
                  />
                </div>
                <UserPropertiesField
                  value={connectProps.userProperties}
                  onChange={(userProperties) => patchConnectProps({ userProperties })}
                />
              </>
            )}
          </div>
        </details>
      </fieldset>
    </OptionsPane>
  );
}

function LastWillFields({
  lwt,
  isV5,
  onChange,
  onPatchProperties,
}: {
  lwt: MqttLwt;
  isV5: boolean;
  onChange: (lwt: MqttLwt) => void;
  onPatchProperties: (patch: Partial<MqttWillProperties>) => void;
}) {
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  return (
    <div className="space-y-2">
      <div className={OPTION_GRID}>
        <OptionField label="Will topic" htmlFor={fid('topic')}>
          <Input
            id={fid('topic')}
            value={lwt.topic}
            onChange={(event) => onChange({ ...lwt, topic: event.target.value })}
            className={FIELD_CLASS}
          />
        </OptionField>
        <QosField id={fid('qos')} value={lwt.qos} onChange={(qos) => onChange({ ...lwt, qos })} />
        <OptionToggle
          label="Retain"
          checked={lwt.retain}
          onChange={(retain) => onChange({ ...lwt, retain })}
        />
      </div>
      <OptionField label="Will payload" htmlFor={fid('payload')}>
        <Textarea
          id={fid('payload')}
          value={lwt.payload}
          onChange={(event) => onChange({ ...lwt, payload: event.target.value })}
          className="font-mono text-xs"
          rows={2}
        />
      </OptionField>
      {isV5 && (
        <details>
          <summary className="cursor-pointer sp-label">MQTT 5 will properties</summary>
          <div className="space-y-2 pt-2">
            <div className={OPTION_GRID}>
              <NumberField
                label="Will delay (s)"
                value={lwt.properties?.willDelayInterval}
                onChange={(willDelayInterval) => onPatchProperties({ willDelayInterval })}
              />
              <NumberField
                label="Message expiry (s)"
                value={lwt.properties?.messageExpiryInterval}
                onChange={(messageExpiryInterval) => onPatchProperties({ messageExpiryInterval })}
              />
              <TextField
                label="Content type"
                value={lwt.properties?.contentType}
                onChange={(contentType) => onPatchProperties({ contentType })}
              />
              <TextField
                label="Response topic"
                value={lwt.properties?.responseTopic}
                onChange={(responseTopic) => onPatchProperties({ responseTopic })}
              />
              <TextField
                label="Correlation data"
                value={lwt.properties?.correlationData}
                onChange={(correlationData) => onPatchProperties({ correlationData })}
              />
            </div>
            <OptionToggle
              label="Mark the payload as UTF-8 text"
              checked={lwt.properties?.payloadFormatIndicator === true}
              onChange={(on) => onPatchProperties({ payloadFormatIndicator: on || undefined })}
            />
            <UserPropertiesField
              value={lwt.properties?.userProperties}
              onChange={(userProperties) => onPatchProperties({ userProperties })}
            />
          </div>
        </details>
      )}
    </div>
  );
}
