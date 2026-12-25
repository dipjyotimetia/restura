import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURES, petCouponsRunnable } from '@shared/arazzo/__tests__/helpers';
import { serializeArazzo } from '@shared/arazzo/document';
import { createInMemoryMessageBus } from '@shared/arazzo/memory-bus';
import Ajv2020 from 'ajv/dist/2020';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JsonReporter } from '../../reporters/json';
import type { Reporter, RequestRunResult, RunResult } from '../../reporters/types';
import { runArazzoWorkflow } from '../arazzoRunner';
import { executeHttp } from '../executors/http';

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;

let server: Server;
let base = '';
const routes: Record<string, Handler> = {};
const seen: string[] = [];

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': typeof body === 'string' ? 'text/plain' : 'application/json',
    ...headers,
  });
  res.end(text);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      seen.push(`${req.method} ${url.pathname}${url.search}`);
      const handler = routes[`${req.method} ${url.pathname}`];
      if (handler) handler(req, body, res);
      else send(res, 404, { error: 'not found' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  routes['GET /api/v3/pet/findByTags'] = (_req, _body, res) => send(res, 200, [{ id: 7 }]);
  routes['GET /api/v3/pet/findByStatus'] = (req, _body, res) =>
    req.headers.authorization === undefined || req.headers.authorization === 'token-xyz'
      ? send(res, 200, [{ id: 8, name: 'rex' }])
      : send(res, 401, {});
  routes['GET /api/v3/pet/7/coupons'] = (_req, _body, res) =>
    send(res, 200, { couponCode: 'SAVE10' });
  routes['POST /api/v3/store/order'] = (_req, body, res) =>
    send(res, 200, { id: 99, ...JSON.parse(body) });
  routes['GET /api/v3/user/login'] = (_req, _body, res) =>
    send(res, 200, 'token-xyz', { 'X-Expires-After': '2030-01-01', 'X-Rate-Limit': '5' });
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

function recorder() {
  const completed: RequestRunResult[] = [];
  let ended: RunResult | undefined;
  const reporter: Reporter = {
    onRequestComplete: (result) => {
      completed.push(result);
    },
    onEnd: (result) => {
      ended = result;
    },
  };
  return { reporter, completed, ended: () => ended };
}

function workspaceWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'restura-arazzo-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('restura workflow run (Arazzo) against a fixture server', () => {
  it('runs every pet-coupons workflow through the CLI HTTP executor', async () => {
    const dir = workspaceWith({
      'pet-coupons.arazzo.yaml': serializeArazzo(petCouponsRunnable(), 'yaml'),
    });
    copyFileSync(join(FIXTURES, 'pet-coupons.openapi.yaml'), join(dir, 'pet-coupons.openapi.yaml'));
    const expected: Record<string, Record<string, unknown>> = {
      'apply-coupon': { apply_coupon_pet_order_id: 99 },
      'buy-available-pet': { buy_pet_order_id: 99 },
      'place-order': { workflow_order_id: 99 },
    };
    for (const [workflowId, outputs] of Object.entries(expected)) {
      const record = recorder();
      const outcome = await runArazzoWorkflow(join(dir, 'pet-coupons.arazzo.yaml'), {
        workflowId,
        inputs:
          workflowId === 'apply-coupon'
            ? { my_pet_tags: ['puppy'] }
            : workflowId === 'place-order'
              ? { pet_id: 7, quantity: 1 }
              : {},
        serverOverrides: { 'pet-coupons': `${base}/api/v3` },
        timeoutMs: 5000,
        allowLocalhost: true,
        reporter: record.reporter,
      });
      expect(outcome.execution?.error).toBeUndefined();
      expect(outcome.execution?.status).toBe('success');
      expect(outcome.execution?.outputs).toEqual(outputs);
      const run = record.ended();
      expect(run?.summary.failed).toBe(0);
      expect(run?.summary.errored).toBe(0);
      expect(record.completed.length).toBe(run?.summary.total);
    }
  });

  it('runs LoginAndRetrievePets with a local copy of its remote source', async () => {
    const dir = workspaceWith({});
    copyFileSync(
      join(FIXTURES, 'LoginAndRetrievePets.arazzo.yaml'),
      join(dir, 'login.arazzo.yaml')
    );
    copyFileSync(join(FIXTURES, 'petstore-login.openapi.yaml'), join(dir, 'petstore.yaml'));
    const record = recorder();
    const outcome = await runArazzoWorkflow(join(dir, 'login.arazzo.yaml'), {
      inputs: { username: 'ada', password: 'secret' },
      sourceOverrides: { petStoreDescription: './petstore.yaml' },
      serverOverrides: { petStoreDescription: `${base}/api/v3` },
      timeoutMs: 5000,
      allowLocalhost: true,
      reporter: record.reporter,
    });
    expect(outcome.execution?.status).toBe('success');
    expect(outcome.execution?.outputs).toEqual({ available: [{ id: 8, name: 'rex' }] });
    // Inputs sent as query parameters stay out of the reported URL.
    const reported = record.completed.map((result) =>
      'url' in result.request.request ? result.request.request.url : ''
    );
    expect(reported.join(' ')).not.toContain('secret');
  });

  it('refuses localhost targets unless --allow-localhost is given', async () => {
    const dir = workspaceWith({
      'pet-coupons.arazzo.yaml': serializeArazzo(petCouponsRunnable(), 'yaml'),
    });
    copyFileSync(join(FIXTURES, 'pet-coupons.openapi.yaml'), join(dir, 'pet-coupons.openapi.yaml'));
    const before = seen.length;
    const outcome = await runArazzoWorkflow(join(dir, 'pet-coupons.arazzo.yaml'), {
      workflowId: 'buy-available-pet',
      inputs: {},
      serverOverrides: { 'pet-coupons': `${base}/api/v3` },
      timeoutMs: 5000,
      allowLocalhost: false,
    });
    expect(outcome.execution?.status).toBe('failed');
    expect(seen.length).toBe(before);
  });

  it('reports blocking validation issues without running anything', async () => {
    const dir = workspaceWith({});
    copyFileSync(join(FIXTURES, 'pet-coupons.arazzo.yaml'), join(dir, 'pet-coupons.arazzo.yaml'));
    copyFileSync(join(FIXTURES, 'pet-coupons.openapi.yaml'), join(dir, 'pet-coupons.openapi.yaml'));
    const before = seen.length;
    const outcome = await runArazzoWorkflow(join(dir, 'pet-coupons.arazzo.yaml'), {
      workflowId: 'apply-coupon',
      inputs: {},
      timeoutMs: 5000,
      allowLocalhost: true,
    });
    expect(outcome.execution).toBeUndefined();
    expect(outcome.issues.some((issue) => issue.code === 'missing-path-parameter')).toBe(true);
    expect(seen.length).toBe(before);
  });

  it('asks for a workflow id when the document has several', async () => {
    await expect(
      runArazzoWorkflow(join(FIXTURES, 'pet-coupons.arazzo.yaml'), {
        inputs: {},
        timeoutMs: 1000,
        allowLocalhost: true,
      })
    ).rejects.toThrow(/has 3 workflows; name one: apply-coupon, buy-available-pet, place-order/);
  });

  it('runs HTTP → Kafka receive → MQTT send with an in-process broker transport', async () => {
    const bus = createInMemoryMessageBus();
    routes['POST /orders'] = (_req, body, res) => {
      const order = JSON.parse(body) as { sku: string; quantity: number };
      send(res, 201, { orderId: 'ord-42' });
      setTimeout(
        () =>
          bus.publish('kafka', 'shop.orders.created', {
            headers: {},
            payload: { orderId: 'ord-42', status: 'CREATED', total: order.quantity * 5 },
          }),
        10
      );
    };
    const record = recorder();
    const outcome = await runArazzoWorkflow(
      join(FIXTURES, 'cross-protocol.arazzo.yaml'),
      {
        inputs: { sku: 'SKU-1', quantity: 2 },
        serverOverrides: { shopApi: base },
        timeoutMs: 5000,
        allowLocalhost: true,
        reporter: record.reporter,
      },
      {
        executeHttp,
        transport: { send: (t, m) => bus.send(t, m), subscribe: (t) => bus.subscribe(t) },
      }
    );
    expect(outcome.execution?.error).toBeUndefined();
    expect(outcome.execution?.outputs).toEqual({ orderId: 'ord-42', total: 10 });
    expect(bus.sent.at(-1)).toEqual({
      protocol: 'mqtt',
      address: 'shop/shipments/requested',
      message: {
        headers: { 'x-order-id': 'ord-42' },
        payload: { orderId: 'ord-42', sku: 'SKU-1', total: 10 },
      },
    });
    expect(record.completed.map((result) => result.request.request.name)).toEqual([
      'orderToShipment/createOrder',
      'orderToShipment/orderCreated (receive kafka shop.orders.created)',
      'orderToShipment/requestShipment (send mqtt shop/shipments/requested)',
    ]);
    expect(readFileSync(join(FIXTURES, 'cross-protocol.arazzo.yaml'), 'utf8')).toContain(
      'arazzo: 1.1.0'
    );
  });

  it('reports a recovered step as passed, by attempt, in a file that fits the schema', async () => {
    let calls = 0;
    routes['GET /flaky'] = (_req, _body, res) => send(res, ++calls < 3 ? 503 : 200, {});
    routes['GET /broken'] = (_req, _body, res) => send(res, 500, {});
    const operation = (path: string) => ({
      operationPath: `{$sourceDescriptions.api.url}#/paths/~1${path}/get`,
    });
    const dir = workspaceWith({
      'api.yaml': JSON.stringify({
        openapi: '3.0.3',
        info: { title: 'a', version: '1' },
        servers: [{ url: base }],
        paths: { '/flaky': { get: { responses: {} } }, '/broken': { get: { responses: {} } } },
      }),
      'flow.arazzo.yaml': JSON.stringify({
        arazzo: '1.0.1',
        info: { title: 't', version: '1' },
        sourceDescriptions: [{ name: 'api', url: './api.yaml', type: 'openapi' }],
        workflows: [
          {
            workflowId: 'main',
            steps: [
              {
                stepId: 'flaky',
                ...operation('flaky'),
                onFailure: [{ name: 'again', type: 'retry', retryAfter: 0, retryLimit: 5 }],
              },
              {
                stepId: 'sub',
                workflowId: 'inner',
                onFailure: [{ name: 'go', type: 'goto', stepId: 'last' }],
              },
              { stepId: 'last', ...operation('flaky') },
            ],
          },
          { workflowId: 'inner', steps: [{ stepId: 'broken', ...operation('broken') }] },
        ],
      }),
    });
    const record = recorder();
    const { execution } = await runArazzoWorkflow(join(dir, 'flow.arazzo.yaml'), {
      workflowId: 'main',
      inputs: {},
      timeoutMs: 5000,
      allowLocalhost: true,
      reporter: record.reporter,
    });
    expect(execution?.error).toBeUndefined();
    const run = record.ended();
    expect(run?.summary).toMatchObject({ total: 6, passed: 6, failed: 0, errored: 0 });
    expect(
      run?.requests.map(({ request, kind, status, recovered }) => [
        request.request.name,
        kind,
        status,
        recovered !== undefined,
      ])
    ).toEqual([
      ['main/flaky', undefined, 503, true],
      ['main/flaky (attempt 2)', undefined, 503, true],
      ['main/flaky (attempt 3)', undefined, 200, false],
      ['inner/broken', undefined, 500, true],
      ['main/sub', 'workflow', 0, true],
      ['main/last', undefined, 200, false],
    ]);
    const report = join(dir, 'report.json');
    await new JsonReporter(report).onEnd(run as RunResult);
    const schema = JSON.parse(
      readFileSync(join(__dirname, '../../../../docs/cli/run-result.schema.json'), 'utf8')
    );
    const validate = new Ajv2020({ strict: true }).compile(schema);
    validate(JSON.parse(readFileSync(report, 'utf8')));
    expect(validate.errors ?? []).toEqual([]);
  });
});
