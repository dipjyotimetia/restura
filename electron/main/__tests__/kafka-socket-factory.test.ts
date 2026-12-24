// @vitest-environment node
//
// ADR-0006: every Kafka broker dial (bootstrap and advertised) goes through
// the execution policy, and the refusal names the broker and the setting.

import type * as dns from 'node:dns';
import { createServer, type Server, Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kafkaErrorMessage } from '../handlers/kafka/kafka-error-message';
import {
  guardedKafkaLookup,
  guardedKafkaSocketFactory,
  KafkaBrokerGuardError,
  type KafkaDnsLookup,
} from '../security/kafka-socket-factory';

const STRICT = { allowLocalhost: false, allowPrivateIPs: false };
const OPEN = { allowLocalhost: true, allowPrivateIPs: true };
const HINT = 'Settings > Security';

/** A fake resolver answering every name with `answers` (or failing with `error`). */
function fakeLookup(answers: dns.LookupAddress[], error?: NodeJS.ErrnoException): KafkaDnsLookup {
  return ((
    _name: string,
    options: dns.LookupOptions,
    callback: (e: NodeJS.ErrnoException | null, a: unknown, f?: number) => void
  ) => {
    const first = answers[0];
    if (error) callback(error, options.all ? [] : '', 0);
    else if (options.all) callback(null, answers);
    else callback(null, first?.address ?? '', first?.family ?? 4);
  }) as unknown as KafkaDnsLookup;
}

function failure(socket: Socket): Promise<Error> {
  return new Promise((resolve) => socket.once('error', resolve));
}

function refusal(fn: () => unknown): KafkaBrokerGuardError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(KafkaBrokerGuardError);
    return err as KafkaBrokerGuardError;
  }
  throw new Error('expected the dial to be refused');
}

describe('guardedKafkaSocketFactory: string check', () => {
  const dial = guardedKafkaSocketFactory(OPEN);

  it('always refuses a cloud metadata literal, naming the broker and the setting', () => {
    const err = refusal(() => dial({ host: '169.254.169.254', port: 9092 }));
    expect(err.message).toContain('169.254.169.254:9092');
    expect(err.message).toContain(HINT);
    expect(err.cause).toBeInstanceOf(Error);
  });

  it('refuses loopback when localhost is disabled', () => {
    const strict = guardedKafkaSocketFactory(STRICT);
    expect(refusal(() => strict({ host: '127.0.0.1', port: 9092 })).message).toContain(
      '127.0.0.1:9092'
    );
    expect(refusal(() => strict({ host: 'localhost', port: 9092 })).message).toContain(HINT);
  });

  it('refuses a private literal unless private IPs are allowed', () => {
    const strict = guardedKafkaSocketFactory({ allowLocalhost: true, allowPrivateIPs: false });
    expect(refusal(() => strict({ host: '10.0.0.5', port: 9092 })).message).toContain(
      '10.0.0.5:9092'
    );
    const socket = guardedKafkaSocketFactory(OPEN)({ host: '10.0.0.5', port: 9092 }) as Socket;
    expect(socket).toBeInstanceOf(Socket);
    socket.on('error', () => undefined);
    socket.destroy();
  });

  it('brackets IPv6 hosts, bare or already bracketed', () => {
    const strict = guardedKafkaSocketFactory(STRICT);
    expect(refusal(() => strict({ host: '::1', port: 9092 })).message).toContain('[::1]:9092');
    expect(refusal(() => strict({ host: '[fd00::1]', port: 9093 })).message).toContain(
      '[fd00::1]:9093'
    );
  });
});

describe('guardedKafkaSocketFactory: DNS check', () => {
  it('refuses a name that resolves to a private address', async () => {
    const dial = guardedKafkaSocketFactory(
      { allowLocalhost: true, allowPrivateIPs: false },
      fakeLookup([{ address: '192.168.1.7', family: 4 }])
    );
    const err = await failure(dial({ host: 'broker.example', port: 9092 }) as Socket);
    expect(err).toBeInstanceOf(KafkaBrokerGuardError);
    expect(err.message).toContain('Kafka broker "broker.example:9092" rejected');
    expect(err.message).toContain('192.168.1.7');
    expect(err.message).toContain(HINT);
  });

  it('refuses a name with any metadata answer even when everything else is allowed', async () => {
    const dial = guardedKafkaSocketFactory(
      OPEN,
      fakeLookup([
        { address: '10.1.1.1', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ])
    );
    const err = await failure(dial({ host: 'broker.example', port: 9092 }) as Socket);
    expect(err).toBeInstanceOf(KafkaBrokerGuardError);
  });

  it('checks a single-answer lookup too', async () => {
    const lookup = guardedKafkaLookup(
      'broker.example',
      'broker.example:9092',
      STRICT,
      fakeLookup([{ address: '10.9.9.9', family: 4 }])
    );
    const single = (all: boolean) =>
      new Promise<unknown>((resolve) =>
        lookup('broker.example', { all } as dns.LookupOneOptions, (err, address) =>
          resolve(err ?? address)
        )
      );
    expect(await single(false)).toBeInstanceOf(KafkaBrokerGuardError);
    const open = guardedKafkaLookup(
      'broker.example',
      'broker.example:9092',
      OPEN,
      fakeLookup([{ address: '10.9.9.9', family: 4 }])
    );
    await expect(
      new Promise((resolve) =>
        open('broker.example', {} as dns.LookupOneOptions, (_err, address) => resolve(address))
      )
    ).resolves.toBe('10.9.9.9');
  });

  it('passes resolver errors through unchanged', async () => {
    const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND nowhere.invalid'), {
      code: 'ENOTFOUND',
    });
    const dial = guardedKafkaSocketFactory(OPEN, fakeLookup([], notFound));
    const err = await failure(dial({ host: 'nowhere.invalid', port: 9092 }) as Socket);
    expect(err).not.toBeInstanceOf(KafkaBrokerGuardError);
    expect((err as NodeJS.ErrnoException).code).toBe('ENOTFOUND');
  });
});

describe('guardedKafkaSocketFactory: allowed dials', () => {
  let server: Server;
  let port = 0;

  beforeAll(async () => {
    server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function connects(socket: Socket): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    socket.destroy();
  }

  it('dials an allowed loopback literal with the abort signal', async () => {
    const dial = guardedKafkaSocketFactory({ allowLocalhost: true, allowPrivateIPs: false });
    await connects(
      dial({ host: '127.0.0.1', port, signal: new AbortController().signal }) as Socket
    );
  });

  it('dials a name pinned to the checked answer', async () => {
    const dial = guardedKafkaSocketFactory(
      { allowLocalhost: true, allowPrivateIPs: false },
      fakeLookup([{ address: '127.0.0.1', family: 4 }])
    );
    await connects(dial({ host: 'broker.test', port }) as Socket);
  });
});

describe('kafkaErrorMessage', () => {
  const guard = new KafkaBrokerGuardError('Kafka broker "10.0.0.5:9092" rejected: private.');

  it('appends the guard reason the client library wrapped', () => {
    const wrapped = new Error('Connection to 10.0.0.5:9092 failed.', { cause: guard });
    const many = new AggregateError([new Error('other'), wrapped], 'Cannot connect to any broker.');
    expect(kafkaErrorMessage(many)).toBe(`Cannot connect to any broker. ${guard.message}`);
  });

  it('leaves other errors, a guard error itself, and deep chains as they are', () => {
    expect(kafkaErrorMessage(guard)).toBe(guard.message);
    expect(kafkaErrorMessage('plain')).toBe('plain');
    expect(kafkaErrorMessage(new Error('x', { cause: 'not an error' }))).toBe('x');
    let deep: Error = guard;
    for (let i = 0; i < 8; i++) deep = new Error(`level ${i}`, { cause: deep });
    // The guard error is nested too deep to look for; only levels it did read show.
    expect(kafkaErrorMessage(deep)).toMatch(/^level 7/);
    expect(kafkaErrorMessage(deep)).not.toContain(guard.message);
  });

  it('names the reason of a refused connection, through the real client library', async () => {
    const { Admin } = await import('@platformatic/kafka');
    const admin = new Admin({
      clientId: 'refused-test',
      bootstrapBrokers: ['127.0.0.1:1'],
      retries: 0,
      connectTimeout: 2_000,
    });
    try {
      const err = await admin.listTopics().catch((e: unknown) => e);
      expect(kafkaErrorMessage(err)).toMatch(/connect ECONNREFUSED 127\.0\.0\.1:1$/);
    } finally {
      await admin.close();
    }
  });

  it('keeps the reason through the real client library', async () => {
    const { Admin } = await import('@platformatic/kafka');
    const admin = new Admin({
      clientId: 'guard-test',
      bootstrapBrokers: ['10.0.0.5:9092'],
      socketFactory: guardedKafkaSocketFactory({ allowLocalhost: true, allowPrivateIPs: false }),
      retries: 0,
      connectTimeout: 2_000,
    });
    try {
      const err = await admin.listTopics().then(
        () => undefined,
        (e: unknown) => e
      );
      const message = kafkaErrorMessage(err);
      expect(message).toContain('Kafka broker "10.0.0.5:9092" rejected');
      expect(message).toContain(HINT);
    } finally {
      await admin.close();
    }
  });
});
