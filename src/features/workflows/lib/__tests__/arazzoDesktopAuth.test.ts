import {
  kafkaBoundSecretHandleId,
  mqttBoundSecretHandleId,
} from '@shared/protocol/broker-secret-id';
import { handleSecret } from '@shared/secrets/secret-ref';
import { describe, expect, it, vi } from 'vitest';
import type { ArazzoDesktopLogin } from '../arazzoBrokerLogins';
import { kafkaDesktopAuth, mqttDesktopAuth } from '../arazzoDesktopAuth';

const MSK_HOST = 'b-1.demo.abc123.c2.kafka.eu-west-1.amazonaws.com:9098';

function context(over: { secure?: boolean; host?: string; copied?: boolean } = {}) {
  const bind = vi.fn(async (_from: string, _to: string) => over.copied ?? true);
  return {
    bind,
    connectionId: 'arazzo-c',
    secure: over.secure ?? false,
    host: over.host ?? 'broker.test:9092',
    label: 'events',
  };
}

const kafkaHandle = (field: 'sasl-password' | 'oauth-token' | 'tls-passphrase') =>
  handleSecret(kafkaBoundSecretHandleId('arazzo-c', field));
const mqttHandle = (field: 'password' | 'tls-passphrase') =>
  handleSecret(mqttBoundSecretHandleId('arazzo-c', field));

describe('kafkaDesktopAuth', () => {
  it('uses PLAINTEXT or SSL without a login', async () => {
    await expect(kafkaDesktopAuth(undefined, context())).resolves.toEqual({
      securityProtocol: 'PLAINTEXT',
    });
    await expect(kafkaDesktopAuth(undefined, context({ secure: true }))).resolves.toEqual({
      securityProtocol: 'SSL',
      tls: {},
    });
  });

  it('sends PLAIN / SCRAM with the password handle bound to the run connection', async () => {
    const ctx = context();
    const login: ArazzoDesktopLogin = {
      username: 'svc',
      mechanism: 'SCRAM-SHA-512',
      passwordKey: 'arazzo:d:k:password',
    };
    await expect(kafkaDesktopAuth(login, ctx)).resolves.toEqual({
      securityProtocol: 'SASL_PLAINTEXT',
      sasl: { mechanism: 'SCRAM-SHA-512', username: 'svc', password: kafkaHandle('sasl-password') },
    });
    expect(ctx.bind).toHaveBeenCalledWith('arazzo:d:k:password', 'kafka:arazzo-c:sasl-password');
  });

  it('sends an OAUTHBEARER token handle bound to oauth-token over SASL_SSL with TLS files', async () => {
    const ctx = context({ secure: true });
    const login: ArazzoDesktopLogin = {
      mechanism: 'OAUTHBEARER',
      tls: { caPath: '/ca.pem', certPath: '/c.pem', keyPath: '/k.pem' },
      passwordKey: 'arazzo:d:k:password',
      tlsPassphraseKey: 'arazzo:d:k:tls-passphrase',
    };
    await expect(kafkaDesktopAuth(login, ctx)).resolves.toEqual({
      securityProtocol: 'SASL_SSL',
      sasl: { mechanism: 'OAUTHBEARER', token: kafkaHandle('oauth-token') },
      tls: {
        caPath: '/ca.pem',
        certPath: '/c.pem',
        keyPath: '/k.pem',
        passphrase: kafkaHandle('tls-passphrase'),
      },
    });
    expect(ctx.bind.mock.calls).toEqual([
      ['arazzo:d:k:password', 'kafka:arazzo-c:oauth-token'],
      ['arazzo:d:k:tls-passphrase', 'kafka:arazzo-c:tls-passphrase'],
    ]);
  });

  it('sends AWS MSK IAM with a named profile, the default one when none is saved', async () => {
    const ctx = context({ secure: true, host: MSK_HOST });
    await expect(
      kafkaDesktopAuth({ mechanism: 'AWS_MSK_IAM', region: 'eu-west-1', profile: 'dev' }, ctx)
    ).resolves.toEqual({
      securityProtocol: 'SASL_SSL',
      sasl: {
        mechanism: 'AWS_MSK_IAM',
        region: 'eu-west-1',
        credentials: { source: 'profile', profile: 'dev' },
      },
      tls: {},
    });
    await expect(
      kafkaDesktopAuth({ mechanism: 'AWS_MSK_IAM', region: 'eu-west-1' }, ctx)
    ).resolves.toMatchObject({
      sasl: { credentials: { source: 'profile', profile: 'default' } },
    });
    expect(ctx.bind).not.toHaveBeenCalled();
  });

  it('sends a certificate-only login as SSL', async () => {
    const ctx = context({ secure: true });
    await expect(
      kafkaDesktopAuth({ tls: { certPath: '/c.pem', keyPath: '/k.pem' } }, ctx)
    ).resolves.toEqual({
      securityProtocol: 'SSL',
      tls: { certPath: '/c.pem', keyPath: '/k.pem' },
    });
  });

  it('refuses logins that are incomplete or do not fit the server, before binding', async () => {
    const ctx = context();
    await expect(kafkaDesktopAuth({ mechanism: 'PLAIN' }, ctx)).rejects.toThrow(
      'Broker login for events: Enter a user name.'
    );
    await expect(
      kafkaDesktopAuth({ tls: { caPath: '/ca.pem' }, username: 'u', passwordKey: 'k' }, ctx)
    ).rejects.toThrow('Broker login for events: TLS files need a kafkas: server URL');
    await expect(
      kafkaDesktopAuth(
        { mechanism: 'AWS_MSK_IAM', region: 'eu-west-1' },
        context({ secure: true, host: 'kafka.internal:9098' })
      )
    ).rejects.toThrow('AWS MSK IAM tokens are only sent to MSK endpoints in eu-west-1');
    expect(ctx.bind).not.toHaveBeenCalled();
  });

  it('says which secret was never saved', async () => {
    await expect(kafkaDesktopAuth({ username: 'svc' }, context())).rejects.toThrow(
      'Broker login for events has no password; enter one in Broker logins.'
    );
    await expect(kafkaDesktopAuth({ mechanism: 'OAUTHBEARER' }, context())).rejects.toThrow(
      'Broker login for events has no token; enter one in Broker logins.'
    );
  });

  it('says which saved secret is gone from main', async () => {
    const gone = () => context({ secure: true, copied: false });
    await expect(kafkaDesktopAuth({ username: 'svc', passwordKey: 'k' }, gone())).rejects.toThrow(
      'The saved broker password is missing; enter it again in Broker logins.'
    );
    await expect(
      kafkaDesktopAuth({ mechanism: 'OAUTHBEARER', passwordKey: 'k' }, gone())
    ).rejects.toThrow('The saved OAuth token is missing; enter it again in Broker logins.');
    await expect(
      kafkaDesktopAuth({ tls: { certPath: '/c', keyPath: '/k' }, tlsPassphraseKey: 'p' }, gone())
    ).rejects.toThrow('The saved key passphrase is missing; enter it again in Broker logins.');
  });
});

describe('mqttDesktopAuth', () => {
  it('adds nothing without a login', async () => {
    await expect(mqttDesktopAuth(undefined, context())).resolves.toEqual({});
  });

  it('sends the user name and the password handle bound to the run connection', async () => {
    const ctx = context();
    await expect(mqttDesktopAuth({ username: 'dev', passwordKey: 'k' }, ctx)).resolves.toEqual({
      username: 'dev',
      password: mqttHandle('password'),
    });
    expect(ctx.bind).toHaveBeenCalledWith('k', 'mqtt:arazzo-c:password');
    await expect(mqttDesktopAuth({ username: 'dev' }, context())).resolves.toEqual({
      username: 'dev',
    });
  });

  it('sends a client certificate with its passphrase handle on mqtts:', async () => {
    const ctx = context({ secure: true });
    await expect(
      mqttDesktopAuth(
        { tls: { certPath: '/c.pem', keyPath: '/k.pem' }, tlsPassphraseKey: 'p' },
        ctx
      )
    ).resolves.toEqual({
      tls: { certPath: '/c.pem', keyPath: '/k.pem', passphrase: mqttHandle('tls-passphrase') },
    });
    expect(ctx.bind).toHaveBeenCalledWith('p', 'mqtt:arazzo-c:tls-passphrase');
  });

  it('refuses a SASL mechanism and TLS files on a plain mqtt: server', async () => {
    await expect(mqttDesktopAuth({ username: 'u', mechanism: 'PLAIN' }, context())).rejects.toThrow(
      'MQTT logins take a user name and password'
    );
    await expect(mqttDesktopAuth({ tls: { caPath: '/ca' } }, context())).rejects.toThrow(
      'TLS files need a mqtts: server URL'
    );
  });
});
