import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadCollection } from '../collectionLoader';

/**
 * Kafka / MQTT connection presets (#984) ride in root `x-restura-kafka` /
 * `x-restura-mqtt` sidecars. The CLI has no broker transport, so `restura run`
 * must load such a collection, skip the presets with a notice, and still run
 * every ordinary request.
 */
const BUNDLED = `opencollection: "1.0.0"
info:
  name: Mixed
bundled: true
items:
  - info:
      type: http
      name: Health
    http:
      method: GET
      url: https://api.example.com/health
  - info:
      name: Events
    items: []
extensions:
  x-restura-kafka:
    - info: { type: kafka, name: Orders }
      folderPath: [Events]
      kafka:
        connection: { bootstrapBrokers: ["localhost:9092"] }
  x-restura-mqtt:
    - info: { type: mqtt, name: Sensors }
      mqtt:
        connection: { brokerUrl: "mqtt://localhost:1883" }
`;

describe('loadCollection with Kafka / MQTT presets', () => {
  let dir: string;
  let file: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'restura-broker-'));
    file = join(dir, 'mixed.yaml');
    await writeFile(file, BUNDLED, 'utf8');
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('skips presets with a notice and keeps runnable requests', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const result = await loadCollection(file);
      expect(result.requests.map((r) => r.request.name)).toEqual(['Health']);
      expect(result.skipped?.map((i) => [i.type, i.path])).toEqual([
        ['kafka', 'Events/Orders'],
        ['mqtt', 'Sensors'],
      ]);
      expect(result.skipped?.every((i) => i.reason.length > 0)).toBe(true);
      const notices = stderr.mock.calls.map((call) => String(call[0]));
      expect(notices).toEqual(
        expect.arrayContaining([
          expect.stringContaining('skipping Kafka preset "Events/Orders"'),
          expect.stringContaining('skipping MQTT preset "Sensors"'),
        ])
      );
    } finally {
      stderr.mockRestore();
    }
  });
});

describe('loadCollection with a saved GraphQL subscription', () => {
  const SUBSCRIPTION = `opencollection: "1.0.0"
info:
  name: Graph
bundled: true
items:
  - info: { type: graphql, name: Viewer }
    graphql:
      method: POST
      url: https://api.example.com/graphql
      body: { query: "query Viewer { viewer { id } }", variables: "{}" }
  - info: { type: graphql, name: Ticks }
    graphql:
      method: POST
      url: https://api.example.com/graphql
      body: { query: "subscription Ticks { tick { n } }", variables: "{}" }
`;

  it('skips it with a reason instead of POSTing it as a query', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'restura-gql-sub-'));
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const file = join(dir, 'graph.yaml');
      await writeFile(file, SUBSCRIPTION, 'utf8');
      const result = await loadCollection(file);
      expect(result.requests.map((r) => r.request.name)).toEqual(['Viewer']);
      expect(result.skipped).toEqual([
        expect.objectContaining({
          name: 'Ticks',
          type: 'graphql-subscription',
          reason: expect.stringContaining('subscriptions'),
        }),
      ]);
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('skipping "Ticks"'));
    } finally {
      stderr.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
