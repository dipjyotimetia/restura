import { describe, expect, it, vi } from 'vitest';
import type { ArazzoStoredBrokerLogin } from '@/store/useArazzoWorkflowStore';
import {
  arazzoLoginStorageKey,
  arazzoTlsPassphraseStorageKey,
  brokerServerUsesTls,
  desktopLoginResolver,
  draftLogin,
  removeArazzoBrokerLogins,
  saveArazzoBrokerLogin,
} from '../arazzoBrokerLogins';

function secretStore() {
  return {
    put: vi.fn(async (_key: string, _value: string, _label?: string) => undefined),
    remove: vi.fn(async (_key: string) => undefined),
  };
}

const kafka: { key: string; protocol: 'kafka' | 'mqtt' } = {
  key: 'events.kafka',
  protocol: 'kafka',
};
const mqtt = { key: 'events.mqtt', protocol: 'mqtt' as const };
const doc = (brokerLogins?: Record<string, ArazzoStoredBrokerLogin>) => ({
  id: 'd',
  ...(brokerLogins ? { brokerLogins } : {}),
});

describe('Arazzo broker logins (desktop): draft to login', () => {
  it('keeps only the fields the mechanism uses, trimmed', () => {
    const tls = { caPath: ' /ca.pem ', certPath: '', keyPath: undefined };
    expect(
      draftLogin('kafka', {
        username: ' svc ',
        mechanism: 'scram-sha-512',
        region: 'eu-west-1',
        profile: 'p',
        ...tls,
      })
    ).toEqual({ username: 'svc', mechanism: 'SCRAM-SHA-512', tls: { caPath: '/ca.pem' } });
    expect(
      draftLogin('kafka', {
        username: 'svc',
        mechanism: 'AWS_MSK_IAM',
        region: ' eu-west-1 ',
        profile: ' ',
      })
    ).toEqual({ mechanism: 'AWS_MSK_IAM', region: 'eu-west-1' });
    expect(
      draftLogin('kafka', { username: 'svc', mechanism: 'AWS_MSK_IAM', profile: 'dev' })
    ).toEqual({ mechanism: 'AWS_MSK_IAM', profile: 'dev' });
    expect(draftLogin('kafka', { username: 'svc', mechanism: 'OAUTHBEARER' })).toEqual({
      mechanism: 'OAUTHBEARER',
    });
    // No mechanism: a certificate-only login, so the user name is dropped.
    expect(
      draftLogin('kafka', { username: 'svc', mechanism: ' ', certPath: 'c', keyPath: 'k' })
    ).toEqual({ tls: { certPath: 'c', keyPath: 'k' } });
    expect(draftLogin('kafka', { username: 'svc' })).toEqual({});
    expect(draftLogin('mqtt', { username: ' dev ' })).toEqual({ username: 'dev' });
    expect(draftLogin('mqtt', { username: '' })).toEqual({});
  });
});

describe('Arazzo broker logins (desktop): save', () => {
  it('stores a typed password in main only and keeps just the user name and mechanism', async () => {
    const secrets = secretStore();
    const login = await saveArazzoBrokerLogin(
      doc(),
      kafka,
      { username: ' svc ', mechanism: 'scram-sha-512', password: 'p4ss' },
      secrets
    );
    expect(login).toEqual({ username: 'svc', mechanism: 'SCRAM-SHA-512', hasPassword: true });
    expect(JSON.stringify(login)).not.toContain('p4ss');
    expect(secrets.put).toHaveBeenCalledWith(
      arazzoLoginStorageKey('d', 'events.kafka'),
      'p4ss',
      'Arazzo broker login events.kafka'
    );
    expect(secrets.remove).not.toHaveBeenCalled();
  });

  it('keeps the saved secret when the field is left empty', async () => {
    const secrets = secretStore();
    const document = doc({ 'events.kafka': { username: 'old', hasPassword: true } });
    await expect(
      saveArazzoBrokerLogin(
        document,
        kafka,
        { username: 'new', mechanism: 'PLAIN', password: '' },
        secrets
      )
    ).resolves.toEqual({ username: 'new', mechanism: 'PLAIN', hasPassword: true });
    expect(secrets.put).not.toHaveBeenCalled();
  });

  it('refuses incomplete logins before storing anything', async () => {
    const secrets = secretStore();
    const save = (draft: Parameters<typeof saveArazzoBrokerLogin>[2], server = kafka) =>
      saveArazzoBrokerLogin(doc(), server, draft, secrets);
    await expect(save({ username: '', mechanism: 'PLAIN', password: 'x' })).rejects.toThrow(
      'Enter a user name.'
    );
    await expect(save({ username: 'u', mechanism: 'GSSAPI', password: '' })).rejects.toThrow(
      'Unknown Kafka SASL mechanism GSSAPI.'
    );
    await expect(save({ username: 'u', mechanism: 'PLAIN', password: '' })).rejects.toThrow(
      'Enter the password.'
    );
    await expect(save({ username: '', mechanism: 'OAUTHBEARER', password: '' })).rejects.toThrow(
      'Enter the OAuth token.'
    );
    await expect(
      save({ username: 'u', mechanism: 'PLAIN', password: 'x', caPath: '/ca', tlsPassphrase: 'p' })
    ).rejects.toThrow('A key passphrase needs a client key file.');
    await expect(save({ username: 'u', mechanism: 'PLAIN', password: 'x' }, mqtt)).rejects.toThrow(
      'MQTT logins take a user name and password'
    );
    expect(secrets.put).not.toHaveBeenCalled();
  });

  it('saves an OAuth token under the password key, and an MSK login with no secret', async () => {
    const secrets = secretStore();
    await expect(
      saveArazzoBrokerLogin(
        doc(),
        kafka,
        { username: 'ignored', mechanism: 'OAUTHBEARER', password: 'tok' },
        secrets
      )
    ).resolves.toEqual({ mechanism: 'OAUTHBEARER', hasPassword: true });
    expect(secrets.put).toHaveBeenCalledWith(
      'arazzo:d:events.kafka:password',
      'tok',
      'Arazzo broker login events.kafka'
    );

    // Switching to MSK IAM deletes the token it no longer uses.
    secrets.put.mockClear();
    await expect(
      saveArazzoBrokerLogin(
        doc({ 'events.kafka': { mechanism: 'OAUTHBEARER', hasPassword: true } }),
        kafka,
        {
          username: '',
          mechanism: 'AWS_MSK_IAM',
          region: 'eu-west-1',
          profile: 'dev',
          password: 'typed but unused',
        },
        secrets
      )
    ).resolves.toEqual({
      mechanism: 'AWS_MSK_IAM',
      region: 'eu-west-1',
      profile: 'dev',
      hasPassword: false,
    });
    expect(secrets.put).not.toHaveBeenCalled();
    expect(secrets.remove).toHaveBeenCalledWith('arazzo:d:events.kafka:password');
  });

  it('stores a key passphrase with a client certificate, and keeps or deletes it later', async () => {
    const secrets = secretStore();
    const files = { certPath: '/c.pem', keyPath: '/k.pem' };
    await expect(
      saveArazzoBrokerLogin(
        doc(),
        kafka,
        { username: '', mechanism: '', password: '', ...files, tlsPassphrase: 'pp' },
        secrets
      )
    ).resolves.toEqual({ tls: files, hasPassword: false, hasTlsPassphrase: true });
    expect(secrets.put).toHaveBeenCalledWith(
      arazzoTlsPassphraseStorageKey('d', 'events.kafka'),
      'pp',
      'Arazzo broker key passphrase events.kafka'
    );

    secrets.put.mockClear();
    const saved = doc({
      'events.kafka': { tls: files, hasPassword: false, hasTlsPassphrase: true },
    });
    await expect(
      saveArazzoBrokerLogin(
        saved,
        kafka,
        { username: '', mechanism: '', password: '', ...files },
        secrets
      )
    ).resolves.toEqual({ tls: files, hasPassword: false, hasTlsPassphrase: true });
    expect(secrets.put).not.toHaveBeenCalled();

    // Dropping the client certificate deletes its passphrase.
    await expect(
      saveArazzoBrokerLogin(
        saved,
        kafka,
        { username: '', mechanism: '', password: '', caPath: '/ca.pem' },
        secrets
      )
    ).resolves.toEqual({ tls: { caPath: '/ca.pem' }, hasPassword: false });
    expect(secrets.remove).toHaveBeenCalledWith('arazzo:d:events.kafka:tls-passphrase');
  });

  it('saves an MQTT user name without a password', async () => {
    const secrets = secretStore();
    await expect(
      saveArazzoBrokerLogin(doc(), mqtt, { username: 'dev', password: '' }, secrets)
    ).resolves.toEqual({ username: 'dev', hasPassword: false });
    expect(secrets.put).not.toHaveBeenCalled();
  });
});

describe('Arazzo broker logins (desktop): remove and resolve', () => {
  it('removes every stored secret of a document', async () => {
    const remove = vi.fn(async (_key: string) => undefined);
    await removeArazzoBrokerLogins(
      doc({
        a: { username: 'u', hasPassword: true },
        'b.c': { username: 'v', hasPassword: false },
      }),
      undefined,
      remove
    );
    expect(remove.mock.calls.map((call) => call[0])).toEqual([
      'arazzo:d:a:password',
      'arazzo:d:a:tls-passphrase',
      'arazzo:d:b.c:password',
      'arazzo:d:b.c:tls-passphrase',
    ]);
  });

  it('removes only the named login, ignores a failing removal, and handles no logins', async () => {
    const remove = vi.fn(async (key: string) => {
      if (key.includes(':a:')) throw new Error('gone');
    });
    await expect(
      removeArazzoBrokerLogins(doc({ a: { username: 'u', hasPassword: true } }), 'a', remove)
    ).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith('arazzo:d:a:password');
    remove.mockClear();
    await removeArazzoBrokerLogins(doc(), undefined, remove);
    expect(remove).not.toHaveBeenCalled();
  });

  const target = {
    kind: 'message' as const,
    source: 'events',
    action: 'send' as const,
    protocol: 'kafka' as const,
    serverName: 'local',
    serverUrl: 'kafka://h:9092',
    address: 'orders',
    requiresAuth: false,
  };

  it('resolves no login for a broker the user never saved one for', () => {
    const resolve = desktopLoginResolver(
      doc({ 'other.server': { username: 'u', hasPassword: true } })
    );
    expect(resolve(target)).toBeUndefined();
  });

  it('resolves the storage keys of a saved secret and key passphrase', () => {
    const resolve = desktopLoginResolver(
      doc({
        events: {
          mechanism: 'OAUTHBEARER',
          tls: { certPath: 'c', keyPath: 'k' },
          hasPassword: true,
          hasTlsPassphrase: true,
        },
      })
    );
    expect(resolve(target)).toEqual({
      mechanism: 'OAUTHBEARER',
      tls: { certPath: 'c', keyPath: 'k' },
      passwordKey: 'arazzo:d:events:password',
      tlsPassphraseKey: 'arazzo:d:events:tls-passphrase',
    });
  });
});

describe('brokerServerUsesTls', () => {
  const sources = {
    events: {
      type: 'asyncapi' as const,
      url: 'events.yaml',
      document: {
        servers: {
          plain: { protocol: 'kafka' },
          secure: { protocol: 'Kafka-Secure' },
          mqtts: { protocol: 'mqtts' },
          odd: { protocol: 7 },
        },
      },
    },
    api: { type: 'openapi' as const, url: 'api.yaml', document: {} },
  } as unknown as Parameters<typeof brokerServerUsesTls>[0];

  it('is true only for servers declared with a TLS protocol', () => {
    const uses = (source: string, server: string) =>
      brokerServerUsesTls(sources, { source, server });
    expect(uses('events', 'secure')).toBe(true);
    expect(uses('events', 'mqtts')).toBe(true);
    expect(uses('events', 'plain')).toBe(false);
    expect(uses('events', 'odd')).toBe(false);
    expect(uses('events', 'missing')).toBe(false);
    expect(uses('api', 'x')).toBe(false);
    expect(uses('nope', 'x')).toBe(false);
  });
});
