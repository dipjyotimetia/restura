import { describe, expect, it } from 'vitest';
import {
  brokerLoginKeys,
  brokerLoginNeedsSecret,
  brokerLoginProblem,
  brokerLoginServerProblem,
  findBrokerLogin,
  isKafkaLoginMechanism,
  isKafkaSaslMechanism,
  KAFKA_LOGIN_MECHANISMS,
  kafkaPasswordLogin,
  listBrokerServers,
} from '../broker-login';
import type { ArazzoSources } from '../sources';

describe('brokerLoginKeys and findBrokerLogin', () => {
  it('lists the server-specific key before the source key', () => {
    expect(brokerLoginKeys({ source: 'events', serverName: 'prod' })).toEqual([
      'events.prod',
      'events',
    ]);
    expect(brokerLoginKeys({ source: 'events' })).toEqual(['events']);
  });

  it('finds the most specific login, falls back to the source, and ignores inherited keys', () => {
    const logins = { events: { username: 'all' }, 'events.prod': { username: 'prod' } };
    expect(findBrokerLogin(logins, { source: 'events', serverName: 'prod' })).toEqual({
      key: 'events.prod',
      login: { username: 'prod' },
    });
    expect(findBrokerLogin(logins, { source: 'events', serverName: 'dev' })).toEqual({
      key: 'events',
      login: { username: 'all' },
    });
    expect(findBrokerLogin(logins, { source: 'toString' })).toBeUndefined();
    expect(findBrokerLogin(undefined, { source: 'events' })).toBeUndefined();
  });
});

describe('isKafkaSaslMechanism', () => {
  it('accepts only the supported SASL mechanisms', () => {
    expect(isKafkaSaslMechanism('SCRAM-SHA-512')).toBe(true);
    expect(isKafkaSaslMechanism('GSSAPI')).toBe(false);
  });
});

describe('listBrokerServers', () => {
  it('lists Kafka and MQTT servers of AsyncAPI sources only', () => {
    const sources: ArazzoSources = {
      api: { type: 'openapi', url: './a', document: { servers: { s: { protocol: 'kafka' } } } },
      empty: { type: 'asyncapi', url: './e', document: null },
      noServers: { type: 'asyncapi', url: './n', document: { asyncapi: '3.0.0' } },
      events: {
        type: 'asyncapi',
        url: './events',
        document: {
          servers: {
            kafka: { protocol: 'Kafka-Secure', host: 'k:9093', security: [{}] },
            mqtt: { protocol: 'mqtts' },
            plain: { protocol: 'kafka', host: 'p:9092' },
            sse: { protocol: 'https', host: 'h' },
            unnamed: { host: 'x' },
            broken: null,
            text: 'x',
          },
        },
      },
    };
    expect(listBrokerServers(sources)).toEqual([
      {
        key: 'events.kafka',
        source: 'events',
        server: 'kafka',
        protocol: 'kafka',
        host: 'k:9093',
        requiresAuth: true,
        secure: true,
      },
      {
        key: 'events.mqtt',
        source: 'events',
        server: 'mqtt',
        protocol: 'mqtt',
        host: '',
        requiresAuth: false,
        secure: true,
      },
      {
        key: 'events.plain',
        source: 'events',
        server: 'plain',
        protocol: 'kafka',
        host: 'p:9092',
        requiresAuth: false,
        secure: false,
      },
    ]);
  });
});

describe('Kafka login mechanisms', () => {
  it('adds OAUTHBEARER and AWS MSK IAM to the password mechanisms', () => {
    expect(KAFKA_LOGIN_MECHANISMS).toEqual([
      'PLAIN',
      'SCRAM-SHA-256',
      'SCRAM-SHA-512',
      'OAUTHBEARER',
      'AWS_MSK_IAM',
    ]);
    expect(isKafkaLoginMechanism('AWS_MSK_IAM')).toBe(true);
    expect(isKafkaLoginMechanism('GSSAPI')).toBe(false);
    expect(isKafkaSaslMechanism('OAUTHBEARER')).toBe(false);
  });
});

describe('kafkaPasswordLogin', () => {
  it('returns the PLAIN / SCRAM user, defaulting to PLAIN', () => {
    expect(kafkaPasswordLogin({ username: 'u' })).toEqual({ mechanism: 'PLAIN', username: 'u' });
    expect(kafkaPasswordLogin({ username: 'u', mechanism: 'SCRAM-SHA-256' })).toEqual({
      mechanism: 'SCRAM-SHA-256',
      username: 'u',
    });
  });

  it('returns undefined for other mechanisms, none, or a missing user', () => {
    expect(kafkaPasswordLogin({ mechanism: 'OAUTHBEARER' })).toBeUndefined();
    expect(kafkaPasswordLogin({})).toBeUndefined();
    expect(kafkaPasswordLogin({ mechanism: 'PLAIN', username: ' ' })).toBeUndefined();
  });
});

describe('brokerLoginNeedsSecret', () => {
  it('asks for a password or token, never for MSK IAM or certificate-only logins', () => {
    expect(brokerLoginNeedsSecret('kafka', { username: 'u' })).toBe(true);
    expect(brokerLoginNeedsSecret('kafka', { mechanism: 'OAUTHBEARER' })).toBe(true);
    expect(brokerLoginNeedsSecret('kafka', { mechanism: 'AWS_MSK_IAM', region: 'eu-west-1' })).toBe(
      false
    );
    expect(brokerLoginNeedsSecret('kafka', { tls: { certPath: 'c', keyPath: 'k' } })).toBe(false);
    expect(brokerLoginNeedsSecret('mqtt', { username: 'u' })).toBe(true);
    expect(brokerLoginNeedsSecret('mqtt', { tls: { caPath: 'ca' } })).toBe(false);
  });
});

describe('brokerLoginProblem', () => {
  const certs = { certPath: '/c.pem', keyPath: '/k.pem' };

  it('accepts complete logins', () => {
    expect(brokerLoginProblem('kafka', { username: 'u' })).toBeUndefined();
    expect(
      brokerLoginProblem('kafka', { username: 'u', mechanism: 'SCRAM-SHA-512' })
    ).toBeUndefined();
    expect(brokerLoginProblem('kafka', { mechanism: 'OAUTHBEARER' })).toBeUndefined();
    expect(
      brokerLoginProblem('kafka', { mechanism: 'AWS_MSK_IAM', region: 'us-gov-west-1' })
    ).toBeUndefined();
    expect(
      brokerLoginProblem('kafka', {
        mechanism: 'AWS_MSK_IAM',
        region: 'eu-west-1',
        profile: 'team.dev@acme',
        tls: { caPath: '/ca.pem' },
      })
    ).toBeUndefined();
    expect(brokerLoginProblem('kafka', { tls: certs })).toBeUndefined();
    expect(brokerLoginProblem('kafka', { tls: { caPath: '/ca.pem' } })).toBeUndefined();
    expect(brokerLoginProblem('mqtt', { username: 'u', tls: certs })).toBeUndefined();
    expect(brokerLoginProblem('mqtt', { tls: certs })).toBeUndefined();
  });

  it('checks the user name against the mechanism', () => {
    expect(brokerLoginProblem('kafka', { mechanism: 'PLAIN' })).toBe('Enter a user name.');
    expect(brokerLoginProblem('kafka', { mechanism: 'SCRAM-SHA-256', username: '  ' })).toBe(
      'Enter a user name.'
    );
    expect(brokerLoginProblem('kafka', { mechanism: 'OAUTHBEARER', username: 'u' })).toBe(
      'OAUTHBEARER logins take no user name.'
    );
    expect(
      brokerLoginProblem('kafka', { mechanism: 'AWS_MSK_IAM', region: 'eu-west-1', username: 'u' })
    ).toBe('AWS_MSK_IAM logins take no user name.');
  });

  it('refuses an unknown mechanism read from storage', () => {
    const login = { mechanism: 'GSSAPI' } as unknown as Parameters<typeof brokerLoginProblem>[1];
    expect(brokerLoginProblem('kafka', login)).toBe('Unknown Kafka SASL mechanism GSSAPI.');
  });

  it('checks the MSK region and profile', () => {
    expect(brokerLoginProblem('kafka', { mechanism: 'AWS_MSK_IAM' })).toBe(
      'Enter the AWS region of the MSK cluster.'
    );
    expect(brokerLoginProblem('kafka', { mechanism: 'AWS_MSK_IAM', region: 'EU-WEST-1' })).toBe(
      'EU-WEST-1 is not an AWS region name.'
    );
    expect(
      brokerLoginProblem('kafka', { mechanism: 'AWS_MSK_IAM', region: 'eu-west-1', profile: 'a b' })
    ).toMatch(/AWS profile name/);
    expect(
      brokerLoginProblem('kafka', { mechanism: 'AWS_MSK_IAM', region: 'eu-west-1', profile: '' })
    ).toBeUndefined();
  });

  it('refuses a mechanism on MQTT', () => {
    expect(brokerLoginProblem('mqtt', { username: 'u', mechanism: 'PLAIN' })).toMatch(
      /not a SASL mechanism/
    );
  });

  it('needs the certificate and key together', () => {
    const problem = 'A client certificate needs both the certificate and the key file.';
    expect(brokerLoginProblem('kafka', { username: 'u', tls: { certPath: '/c' } })).toBe(problem);
    expect(brokerLoginProblem('mqtt', { tls: { keyPath: '/k', certPath: ' ' } })).toBe(problem);
  });

  it('needs some way to log in', () => {
    expect(brokerLoginProblem('kafka', {})).toBe('Choose a mechanism or add a client certificate.');
    expect(brokerLoginProblem('mqtt', { tls: {} })).toBe(
      'Enter a user name or add a client certificate.'
    );
  });
});

describe('brokerLoginServerProblem', () => {
  const msk = { mechanism: 'AWS_MSK_IAM', region: 'eu-west-1' } as const;
  const mskHost = 'b-1.c.abc.c2.kafka.eu-west-1.amazonaws.com:9098';

  it('accepts logins that fit the server', () => {
    expect(
      brokerLoginServerProblem(
        { username: 'u' },
        { protocol: 'kafka', secure: false, host: 'k:9092' }
      )
    ).toBeUndefined();
    expect(
      brokerLoginServerProblem(
        { tls: { caPath: '/ca' } },
        { protocol: 'mqtt', secure: true, host: 'm:8883' }
      )
    ).toBeUndefined();
    expect(
      brokerLoginServerProblem(msk, { protocol: 'kafka', secure: true, host: mskHost })
    ).toBeUndefined();
  });

  it('refuses TLS files on a server without TLS', () => {
    expect(
      brokerLoginServerProblem(
        { tls: { caPath: '/ca' } },
        { protocol: 'kafka', secure: false, host: 'k:9092' }
      )
    ).toBe('TLS files need a kafkas: server URL; k:9092 does not use TLS.');
    expect(
      brokerLoginServerProblem(
        { username: 'u', tls: { certPath: '/c', keyPath: '/k' } },
        { protocol: 'mqtt', secure: false, host: 'm:1883' }
      )
    ).toBe('TLS files need a mqtts: server URL; m:1883 does not use TLS.');
  });

  it('sends MSK IAM tokens only over TLS to MSK endpoints in the region', () => {
    expect(
      brokerLoginServerProblem(msk, { protocol: 'kafka', secure: false, host: mskHost })
    ).toMatch(/needs a kafkas:/);
    expect(
      brokerLoginServerProblem(msk, { protocol: 'kafka', secure: true, host: 'evil.example:9098' })
    ).toMatch(/only sent to MSK endpoints in eu-west-1.*evil\.example:9098 is not one/);
    expect(
      brokerLoginServerProblem(
        { mechanism: 'AWS_MSK_IAM' },
        { protocol: 'kafka', secure: true, host: mskHost }
      )
    ).toMatch(/is not one/);
  });
});
