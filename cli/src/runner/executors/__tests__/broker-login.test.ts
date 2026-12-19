import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { describe, expect, it, vi } from 'vitest';
import { parseBrokerLogins, parseBrokerTls } from '../../../commands/brokerAuthFlags';
import { kafkaAuthOptions, mqttAuthOptions, TLS_FILE_MAX_BYTES } from '../broker-auth';
import type { BrokerPolicy } from '../broker-guard';

const target = (
  serverName?: string,
  protocol: 'kafka' | 'mqtt' = 'kafka',
  serverUrl = 'kafka://broker.test:9092'
): ArazzoMessageTarget => ({
  kind: 'message',
  source: 'shopEvents',
  action: 'receive',
  protocol,
  ...(serverName ? { serverName } : {}),
  serverUrl,
  address: 'orders',
  requiresAuth: true,
});

const policy = (auth: string[] = [], tls: string[] = []): BrokerPolicy => ({
  allowLocalhost: false,
  logins: parseBrokerLogins(auth),
  tls: parseBrokerTls(tls),
});

const kafka = (t: ArazzoMessageTarget, p: BrokerPolicy, env: NodeJS.ProcessEnv = {}, deps = {}) =>
  kafkaAuthOptions(t, new URL(t.serverUrl), p, { env, ...deps });

function tempFile(name: string, content: string | Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'restura-broker-auth-'));
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

describe('kafkaAuthOptions — passwords', () => {
  it('picks the most specific login and reads the password at dial time', async () => {
    const p = policy([
      'shopEvents=plain:any:ANY_PASS',
      'shopEvents.kafka=scram-sha-512:svc:SVC_PASS',
    ]);
    const env = { SVC_PASS: 's3cret', ANY_PASS: 'other' };
    expect(await kafka(target('kafka'), p, env)).toEqual({
      sasl: { mechanism: 'SCRAM-SHA-512', username: 'svc', password: 's3cret' },
    });
    expect((await kafka(target('other'), p, env)).sasl).toEqual({
      mechanism: 'PLAIN',
      username: 'any',
      password: 'other',
    });
    expect(await kafka(target('kafka'), { allowLocalhost: false }, env)).toEqual({});
  });

  it('names a missing variable without printing any value', async () => {
    await expect(
      kafka(target(), policy(['shopEvents=plain:svc:MISSING_PASS']), {})
    ).rejects.toThrow(/MISSING_PASS, which is not set/);
  });

  it('sends a basic (MQTT-style) login on Kafka as PLAIN and adds tls {} for kafkas:', async () => {
    const t = target(undefined, 'kafka', 'kafkas://broker.test:9093');
    expect(await kafka(t, policy(['shopEvents=basic:u:P']), { P: 'pw' })).toEqual({
      tls: {},
      sasl: { mechanism: 'PLAIN', username: 'u', password: 'pw' },
    });
  });

  it('refuses a programmatic login that needs a secret but names no variable', async () => {
    await expect(
      kafka(target(), { allowLocalhost: false, logins: { shopEvents: { username: 'u' } } })
    ).rejects.toThrow(/needs an environment variable/);
  });
});

describe('kafkaAuthOptions — OAUTHBEARER', () => {
  it('reads the token from the environment', async () => {
    expect(
      await kafka(target(), policy(['shopEvents=oauthbearer:KAFKA_TOKEN']), {
        KAFKA_TOKEN: 'tok-123',
      })
    ).toEqual({ sasl: { mechanism: 'OAUTHBEARER', token: 'tok-123' } });
  });

  it('names the missing token variable only', async () => {
    const error = await kafka(target(), policy(['shopEvents=oauthbearer:KAFKA_TOKEN']), {
      OTHER: 'tok-123',
    }).catch((e: Error) => e);
    expect(String(error)).toMatch(/KAFKA_TOKEN, which is not set/);
    expect(String(error)).not.toMatch(/tok-123/);
  });
});

describe('kafkaAuthOptions — AWS MSK IAM', () => {
  const msk = 'kafkas://b-1.demo.abc123.c2.kafka.eu-west-1.amazonaws.com:9098';
  const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret-key' };

  it('signs an OAUTHBEARER token with injected credentials, one provider per login per run', async () => {
    const load = vi.fn().mockResolvedValue(creds);
    const awsCredentials = vi.fn().mockReturnValue(load);
    const p = policy(['shopEvents=aws-msk-iam:eu-west-1:analytics']);
    const first = await kafka(target(undefined, 'kafka', msk), p, {}, { awsCredentials });
    const second = await kafka(target(undefined, 'kafka', msk), p, {}, { awsCredentials });
    expect(first.tls).toEqual({});
    expect(first.sasl?.mechanism).toBe('OAUTHBEARER');
    expect(second.sasl?.token).toBe(first.sasl?.token);
    expect(awsCredentials).toHaveBeenCalledTimes(1);
    expect(awsCredentials).toHaveBeenCalledWith('analytics');
    const provider = first.sasl?.token as () => Promise<string>;
    const token = await provider();
    const url = Buffer.from(token, 'base64url').toString('utf8');
    expect(url).toMatch(
      /^https:\/\/kafka\.eu-west-1\.amazonaws\.com\/\?Action=kafka-cluster%3AConnect/
    );
    expect(url).toContain('AKIDEXAMPLE');
    expect(url).not.toContain('secret-key');
  });

  it('wraps a credential chain failure with the login key', async () => {
    const awsCredentials = () => () => Promise.reject(new Error('no profile'));
    const p = policy(['shopEvents=aws-msk-iam:eu-west-1']);
    const options = await kafka(target(undefined, 'kafka', msk), p, {}, { awsCredentials });
    await expect((options.sasl?.token as () => Promise<string>)()).rejects.toThrow(
      /'shopEvents' could not load AWS credentials for MSK IAM: no profile/
    );
  });

  it('refuses a non-MSK host and a plaintext URL before any credential is loaded', async () => {
    const awsCredentials = vi.fn();
    const p = policy(['shopEvents=aws-msk-iam:eu-west-1']);
    await expect(
      kafka(target(undefined, 'kafka', 'kafkas://broker.test:9098'), p, {}, { awsCredentials })
    ).rejects.toThrow(/only sent to MSK endpoints in eu-west-1/);
    await expect(
      kafka(
        target(undefined, 'kafka', 'kafkas://b-1.x.kafka.us-east-1.amazonaws.com:9098'),
        p,
        {},
        { awsCredentials }
      )
    ).rejects.toThrow(/only sent to MSK endpoints/);
    await expect(
      kafka(target(undefined, 'kafka', msk.replace('kafkas:', 'kafka:')), p, {}, { awsCredentials })
    ).rejects.toThrow(/needs a kafkas: \(TLS\) server URL/);
    expect(awsCredentials).not.toHaveBeenCalled();
  });
});

describe('broker TLS files', () => {
  const tlsTarget = target('kafka', 'kafka', 'kafkas://broker.test:9093');

  it('reads CA, certificate and key at dial time with the passphrase from the environment', async () => {
    const ca = tempFile('ca.pem', 'CA-PEM');
    const cert = tempFile('cert.pem', 'CERT-PEM');
    const key = tempFile('key.pem', 'KEY-PEM');
    const p = policy([], [`shopEvents=ca=${ca},cert=${cert},key=${key},passphrase-env=KEY_PASS`]);
    const options = await kafka(tlsTarget, p, { KEY_PASS: 'pp' });
    expect(options.sasl).toBeUndefined();
    expect(options.tls?.ca?.toString()).toBe('CA-PEM');
    expect(options.tls?.cert?.toString()).toBe('CERT-PEM');
    expect(options.tls?.key?.toString()).toBe('KEY-PEM');
    expect(options.tls?.passphrase).toBe('pp');
  });

  it('resolves TLS files apart from the login, each by its own most specific key', async () => {
    const ca = tempFile('ca.pem', 'CA-PEM');
    const p = policy(['shopEvents.kafka=scram-sha-256:svc:P'], [`shopEvents=ca=${ca}`]);
    const options = await kafka(tlsTarget, p, { P: 'pw' });
    expect(options.sasl?.username).toBe('svc');
    expect(options.tls?.ca?.toString()).toBe('CA-PEM');
  });

  it('names a missing file by path and a missing passphrase variable by name', async () => {
    await expect(
      kafka(tlsTarget, policy([], ['shopEvents=ca=/nonexistent/ca.pem']))
    ).rejects.toThrow(/Could not read the TLS CA file \/nonexistent\/ca\.pem .*\(ENOENT\)/);
    const cert = tempFile('c.pem', 'C');
    await expect(
      kafka(tlsTarget, policy([], [`shopEvents=cert=${cert},key=${cert},passphrase-env=KP`]), {})
    ).rejects.toThrow(/KP, which is not set/);
  });

  it('refuses a file over 256 KiB or a directory without printing content', async () => {
    const big = tempFile('big.pem', Buffer.alloc(TLS_FILE_MAX_BYTES + 1, 'S'));
    const error = await kafka(tlsTarget, policy([], [`shopEvents=ca=${big}`])).catch(
      (e: Error) => e
    );
    expect(String(error)).toMatch(/big\.pem .* is larger than 256 KiB/);
    expect(String(error)).not.toMatch(/SSSS/);
    await expect(kafka(tlsTarget, policy([], [`shopEvents=ca=${tmpdir()}`]))).rejects.toThrow(
      /is not a file/
    );
  });

  it('refuses TLS files for a broker URL without TLS', async () => {
    const ca = tempFile('ca.pem', 'CA');
    await expect(kafka(target(), policy([], [`shopEvents=ca=${ca}`]))).rejects.toThrow(
      /TLS files need a kafkas: server URL/
    );
  });
});

describe('mqttAuthOptions', () => {
  const mqttTarget = (url = 'mqtt://broker.test:1883') => target('mqtt', 'mqtt', url);
  const mqtt = (t: ArazzoMessageTarget, p: BrokerPolicy, env: NodeJS.ProcessEnv = {}) =>
    mqttAuthOptions(t, new URL(t.serverUrl), p, { env });

  it('returns the user name and password, or nothing without a login', async () => {
    expect(await mqtt(mqttTarget(), policy(['shopEvents=basic:dev:P']), { P: 'pw' })).toEqual({
      username: 'dev',
      password: 'pw',
    });
    expect(await mqtt(mqttTarget(), { allowLocalhost: false })).toEqual({});
  });

  it('adds the client certificate and CA for mqtts:', async () => {
    const ca = tempFile('ca.pem', 'CA');
    const cert = tempFile('c.pem', 'C');
    const key = tempFile('k.pem', 'K');
    const options = await mqtt(
      mqttTarget('mqtts://broker.test:8883'),
      policy([], [`shopEvents=ca=${ca},cert=${cert},key=${key}`])
    );
    expect(options.username).toBeUndefined();
    expect(options.ca?.toString()).toBe('CA');
    expect(options.cert?.toString()).toBe('C');
    expect(options.key?.toString()).toBe('K');
  });

  it('refuses a Kafka SASL login on an MQTT server', async () => {
    await expect(
      mqtt(mqttTarget(), policy(['shopEvents=scram-sha-256:u:P']), { P: 'pw' })
    ).rejects.toThrow(/not a SASL mechanism/);
  });
});
