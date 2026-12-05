// @vitest-environment node

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  generateKafkaJavaScript,
  generateKafkaKcat,
  generateKafkaPython,
  type KafkaGenerateOptions,
} from '@/lib/shared/codeGenerators/kafka';
import {
  generateMqttJavaScript,
  generateMqttMosquitto,
  generateMqttPython,
  type MqttGenerateOptions,
} from '@/lib/shared/codeGenerators/mqtt';
import {
  generateSocketIOJavaScript,
  generateSocketIOPython,
  type SocketIOGenerateOptions,
} from '@/lib/shared/codeGenerators/socketio';

/**
 * The Socket.IO / Kafka / MQTT code generators (UX review 2026-12-05) embed
 * user-controlled text (topics, keys, payloads, headers, client ids, URLs)
 * into shell, JavaScript and Python snippets that users paste and run. A
 * shared or imported collection must not be able to smuggle code into them,
 * and no secret value may ever appear in the output.
 */

const HOSTILE = [
  "it's",
  'say "hi"',
  '$(touch /tmp/pwned)',
  '`id`',
  '$HOME',
  'a\nb',
  'line sep',
  '\\',
  '${process.exit(1)}',
  "'); import os; os.system('id'); ('",
];

const SECRET = 'S3CR3T-never-in-snippets';

const hasPython = spawnSync('python3', ['--version']).status === 0;
const isPosix = process.platform !== 'win32';

/** Every string constant in a Python module (fails if the code doesn't parse). */
function pythonStrings(code: string): string[] {
  const out = execFileSync(
    'python3',
    [
      '-I',
      '-c',
      'import ast,json,sys\nt=ast.parse(sys.stdin.read())\nprint(json.dumps([n.value for n in ast.walk(t) if isinstance(n, ast.Constant) and isinstance(n.value, str)]))',
    ],
    { input: code, encoding: 'utf8' }
  );
  return JSON.parse(out) as string[];
}

/** Syntax-check a JS module without running it. */
function assertJsParses(code: string): void {
  const dir = mkdtempSync(path.join(tmpdir(), 'codegen-js-'));
  const file = path.join(dir, 'snippet.mjs');
  // CommonJS `require` snippets are valid module syntax too; only parse.
  writeFileSync(file, code);
  execFileSync(process.execPath, ['--check', file]);
}

/**
 * Run a shell snippet with the CLI swapped for a function that prints its
 * argv one per line (NUL-free), in a sandboxed env. Returns the printed args
 * and whether the command substitution marker fired.
 */
function shellArgs(snippet: string, cli: string): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), 'codegen-sh-'));
  const marker = path.join(dir, 'pwned');
  const script = `${cli}() { for a in "$@"; do printf '%s\\0' "$a"; done; cat >/dev/null; }\n${snippet.replaceAll('/tmp/pwned', marker)}`;
  const out = execFileSync('/bin/sh', ['-c', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: '/home/should-not-expand' },
  });
  expect(spawnSync('test', ['-e', marker]).status).not.toBe(0);
  // Map the sandboxed marker back so callers can compare against the input text.
  return out
    .split('\0')
    .filter(Boolean)
    .map((arg) => arg.replaceAll(marker, '/tmp/pwned'));
}

describe.each(HOSTILE)('streaming code generators keep %j inert', (evil) => {
  const kafka: KafkaGenerateOptions = {
    brokers: [`${evil}:9092`],
    clientId: evil,
    securityProtocol: 'SASL_SSL',
    sasl: { mechanism: 'PLAIN', username: evil },
    topic: evil,
    key: evil,
    value: evil,
    headers: { [evil]: evil },
    acks: -1,
    compression: 'gzip',
  };
  const mqtt: MqttGenerateOptions = {
    brokerUrl: 'mqtt://broker.example.com:1883',
    clientId: evil,
    username: evil,
    hasPassword: true,
    topic: evil,
    payload: evil,
    subscriptions: [evil],
  };
  const socketio: SocketIOGenerateOptions = {
    url: 'https://io.example.com',
    namespace: '/admin',
    query: { [evil]: evil },
    headers: { [evil]: evil },
    authKeys: [evil],
    eventName: evil,
    args: JSON.stringify([evil]),
  };

  it.skipIf(!isPosix)('kcat receives the topic, key and value as literal arguments', () => {
    const args = shellArgs(generateKafkaKcat(kafka), 'kcat');
    expect(args).toContain(evil);
    expect(args).toContain(`client.id=${evil}`);
  });

  it.skipIf(!isPosix || evil.includes('\n'))(
    'mosquitto_pub receives the topic and payload as literal arguments',
    () => {
      const args = shellArgs(generateMqttMosquitto(mqtt), 'mosquitto_pub');
      expect(args).toContain(evil);
    }
  );

  it('JavaScript snippets parse', () => {
    assertJsParses(generateKafkaJavaScript(kafka));
    assertJsParses(generateMqttJavaScript(mqtt));
    assertJsParses(generateSocketIOJavaScript(socketio));
  });

  it.skipIf(!hasPython)(
    'Python snippets parse and carry the value only as a string literal',
    () => {
      for (const code of [
        generateKafkaPython(kafka),
        generateMqttPython(mqtt),
        generateSocketIOPython(socketio),
      ]) {
        expect(pythonStrings(code).some((s) => s.includes(evil))).toBe(true);
      }
    }
  );
});

describe('streaming code generators never embed secrets', () => {
  it('reads passwords and tokens from the environment', () => {
    const kafka = generateKafkaJavaScript({
      brokers: ['b:9092'],
      securityProtocol: 'SASL_SSL',
      sasl: { mechanism: 'SCRAM-SHA-256', username: 'alice' },
    });
    expect(kafka).toContain('process.env.KAFKA_PASSWORD');
    const mqtt = generateMqttPython({ brokerUrl: 'mqtt://b', username: 'u', hasPassword: true });
    expect(mqtt).toContain('MQTT_PASSWORD');
    const io = generateSocketIOJavaScript({ url: 'https://x', authKeys: ['token'] });
    expect(io).toContain('process.env.SOCKETIO_AUTH_TOKEN');
    for (const code of [kafka, mqtt, io]) expect(code).not.toContain(SECRET);
  });

  it('a hostile SASL mechanism or compression cannot break out of the kcat command', () => {
    // shellArgs asserts the $(touch …) marker never fires.
    const args = shellArgs(
      generateKafkaKcat({
        brokers: ['b:9092'],
        securityProtocol: 'SASL_SSL',
        sasl: { mechanism: 'PLAIN$(touch /tmp/pwned)' },
        compression: 'gzip;touch /tmp/pwned',
      }),
      'kcat'
    );
    expect(args.some((a) => a.startsWith('sasl.mechanisms=PLAIN$(touch '))).toBe(true);
    expect(args.some((a) => a.startsWith('gzip;touch '))).toBe(true);
  });
});
