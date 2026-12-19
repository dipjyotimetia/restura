import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { describe, expect, it } from 'vitest';
import { parseBrokerLogins } from '../../../commands/workflow';
import { brokerCredentials } from '../broker-guard';

const target = (serverName?: string): ArazzoMessageTarget => ({
  kind: 'message',
  source: 'shopEvents',
  action: 'receive',
  protocol: 'kafka',
  ...(serverName ? { serverName } : {}),
  serverUrl: 'kafka://broker.test:9092',
  address: 'orders',
  requiresAuth: true,
});

describe('--broker-auth', () => {
  it('parses Kafka SASL and MQTT logins, keeping a colon inside the user name', () => {
    expect(
      parseBrokerLogins([
        'shopEvents.kafka=scram-sha-256:svc:orders:KAFKA_PASS',
        'shopEvents=basic:device-1:MQTT_PASS',
      ])
    ).toEqual({
      'shopEvents.kafka': {
        username: 'svc:orders',
        mechanism: 'SCRAM-SHA-256',
        passwordEnv: 'KAFKA_PASS',
      },
      shopEvents: { username: 'device-1', passwordEnv: 'MQTT_PASS' },
    });
  });

  it('refuses unknown mechanisms and a password typed in place of a variable name', () => {
    expect(() => parseBrokerLogins(['a=gssapi:u:ENV'])).toThrow(/mechanism/);
    expect(() => parseBrokerLogins(['a=plain:u:hunter2!'])).toThrow(/ENV_VAR/);
    expect(() => parseBrokerLogins(['a=plain:u:hunter2!'])).not.toThrow(/hunter2/);
  });

  it('picks the most specific login and reads the password from the environment at dial time', () => {
    const logins = parseBrokerLogins([
      'shopEvents=plain:any:ANY_PASS',
      'shopEvents.kafka=scram-sha-512:svc:SVC_PASS',
    ]);
    const env = { SVC_PASS: 's3cret', ANY_PASS: 'other' };
    expect(brokerCredentials(target('kafka'), { allowLocalhost: false, logins }, env)).toEqual({
      username: 'svc',
      mechanism: 'SCRAM-SHA-512',
      password: 's3cret',
    });
    expect(
      brokerCredentials(target('mqtt'), { allowLocalhost: false, logins }, env)?.username
    ).toBe('any');
    expect(brokerCredentials(target('kafka'), { allowLocalhost: false }, env)).toBeUndefined();
  });

  it('names a missing variable without printing any value', () => {
    const logins = parseBrokerLogins(['shopEvents=plain:svc:MISSING_PASS']);
    expect(() => brokerCredentials(target(), { allowLocalhost: false, logins }, {})).toThrow(
      /MISSING_PASS, which is not set/
    );
  });
});
