import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runExitCode } from '../../commands/run';
import { runCollection } from '../../runner/runner';
import { CompositeReporter } from '../composite';
import { renderHtml } from '../html';
import { JsonReporter } from '../json';
import { renderJUnitXml } from '../junit';
import type { Reporter, RunResult } from '../types';

/**
 * The JSON reporter's output is a documented contract
 * (docs/cli/run-result.schema.json, `schemaVersion: 1`): a real run's file must
 * validate against it, including the entries for items the CLI could not run.
 */
let server: Server;
let baseUrl: string;
let dir: string;
let jsonText: string;
let result: RunResult;

const COLLECTION = (url: string) => `opencollection: "1.0.0"
info:
  name: Mixed
bundled: true
items:
  - info:
      type: http
      name: Health
    http:
      method: GET
      url: ${url}/health
  - info:
      name: Events
    items: []
extensions:
  x-restura-kafka:
    - info: { type: kafka, name: Orders }
      folderPath: [Events]
      kafka:
        connection: { bootstrapBrokers: ["localhost:9092"] }
  x-restura-socketio:
    - info: { type: socketio, name: Chat }
      socketio:
        url: https://chat.example.com
`;

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.statusCode = 200;
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  dir = await mkdtemp(join(tmpdir(), 'restura-schema-'));
  const file = join(dir, 'c.yaml');
  await writeFile(file, COLLECTION(baseUrl), 'utf8');
  const out = join(dir, 'r.json');
  let final: RunResult | undefined;
  const capture: Reporter = {
    onEnd: (r) => {
      final = r;
    },
  };
  await runCollection(
    file,
    { envVars: {}, bail: false, timeoutMs: 2000, allowLocalhost: true },
    new CompositeReporter([new JsonReporter(out), capture])
  );
  result = final as RunResult;
  jsonText = await readFile(out, 'utf8');
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

describe('restura run --reporter json contract', () => {
  it('validates against docs/cli/run-result.schema.json', async () => {
    const schema = JSON.parse(
      await readFile(join(__dirname, '../../../../docs/cli/run-result.schema.json'), 'utf8')
    );
    const validate = new Ajv2020({ strict: true }).compile(schema);
    const data: unknown = JSON.parse(jsonText);
    const ok = validate(data);
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it('carries schemaVersion and reports skipped items with a reason, outside the request counts', () => {
    const json = JSON.parse(jsonText);
    expect(json.schemaVersion).toBe(1);
    expect(json.summary).toMatchObject({ total: 1, passed: 1, skippedItems: 2 });
    expect(json.requests).toHaveLength(1);
    expect(json.skippedItems).toEqual([
      expect.objectContaining({ type: 'kafka', path: 'Events/Orders', status: 'skipped' }),
      expect.objectContaining({ type: 'socketio', path: 'Chat', status: 'skipped' }),
    ]);
    expect(json.skippedItems.every((i: { reason: string }) => i.reason.length > 0)).toBe(true);
  });

  it('JUnit emits <skipped message> per skipped item and counts them', () => {
    const xml = renderJUnitXml(result);
    expect(xml).toMatch(
      /<testcase classname="kafka" name="Events\/Orders"[^>]*><skipped message="[^"]+"\/>/
    );
    expect(xml).toMatch(
      /<testcase classname="socketio" name="Chat"[^>]*><skipped message="[^"]+"\/>/
    );
    expect(xml).toContain('tests="3"');
    expect(xml).toContain('skipped="2"');
  });

  it('HTML lists skipped items', () => {
    const html = renderHtml(result);
    expect(html).toContain('SKIPPED');
    expect(html).toContain('Events/Orders');
  });
});

describe('runExitCode', () => {
  const base = (over: Partial<RunResult>): RunResult => ({
    meta: { collectionName: 'x', collectionDir: '/x', startedAt: 0 },
    durationMs: 0,
    requests: [],
    summary: { total: 1, passed: 1, failed: 0, errored: 0 },
    ...over,
  });
  const skippedItem = {
    name: 'a',
    path: 'a',
    type: 'kafka',
    status: 'skipped' as const,
    reason: 'r',
  };

  it('is 0 when all requests passed, even if items were skipped', () => {
    expect(runExitCode(base({ skippedItems: [skippedItem] }), {})).toBe(0);
  });

  it('is 1 with --fail-on-skip when anything was skipped', () => {
    expect(runExitCode(base({ skippedItems: [skippedItem] }), { failOnSkip: true })).toBe(1);
    expect(runExitCode(base({}), { failOnSkip: true })).toBe(0);
  });

  it('skipped items never satisfy "at least one request ran"', () => {
    const none = base({
      summary: { total: 0, passed: 0, failed: 0, errored: 0 },
      skippedItems: [skippedItem],
    });
    expect(runExitCode(none, {})).toBe(1);
  });
});
