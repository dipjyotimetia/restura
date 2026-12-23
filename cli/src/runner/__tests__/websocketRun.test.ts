import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import type { Reporter, RunResult } from '../../reporters/types';
import { loadCollection } from '../collectionLoader';
import { runCollection } from '../runner';

/**
 * WebSocket items run through the dispatcher (#881): variables resolve, frames
 * come back as `streamEvents`, collection-level test scripts apply, and the
 * SSRF guard refuses loopback unless allowed.
 */
let wss: WebSocketServer;
let port: number;
let dir: string;
const upgradeHeaders: IncomingMessage['headers'][] = [];
const upgradeUrls: (string | undefined)[] = [];

const collection = (url: string) => `opencollection: "1.0.0"
info:
  name: WS run
bundled: true
request:
  scripts:
    - type: tests
      code: |
        pm.test('upgraded', () => pm.expect(pm.response.code).to.equal(101));
items:
  - info:
      type: websocket
      name: Echo
    websocket:
      url: ${url}
      headers:
        - name: X-Run
          value: "{{runId}}"
`;

beforeAll(async () => {
  wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.on('listening', resolve));
  port = (wss.address() as AddressInfo).port;
  wss.on('connection', (socket, req) => {
    upgradeHeaders.push(req.headers);
    upgradeUrls.push(req.url);
    socket.send('hello');
    socket.on('message', (data) => socket.send(`echo:${data.toString()}`));
  });
  dir = await mkdtemp(join(tmpdir(), 'restura-ws-'));
});

afterAll(async () => {
  for (const client of wss.clients) client.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

function collect(): { reporter: Reporter; result: () => RunResult } {
  let final: RunResult | undefined;
  return {
    reporter: {
      onEnd: (r) => {
        final = r;
      },
    },
    result: () => final as RunResult,
  };
}

describe('WebSocket collection items', () => {
  it('loads as a runnable websocket request (not skipped)', async () => {
    const file = join(dir, 'load.yaml');
    await writeFile(file, collection(`ws://127.0.0.1:${port}`), 'utf8');
    const loaded = await loadCollection(file);
    expect(loaded.requests.map((r) => [r.type, r.request.name])).toEqual([['websocket', 'Echo']]);
    expect(loaded.skipped ?? []).toEqual([]);
  });

  it('connects, substitutes variables into the handshake, captures frames and runs scripts', async () => {
    const file = join(dir, 'run.yaml');
    await writeFile(file, collection(`ws://127.0.0.1:${port}`), 'utf8');
    const sink = collect();
    await runCollection(
      file,
      {
        envVars: { runId: 'run-42' },
        bail: false,
        timeoutMs: 2000,
        allowLocalhost: true,
        wsDurationMs: 2000,
        wsMaxMessages: 1,
      },
      sink.reporter
    );
    const result = sink.result();
    expect(result.summary).toMatchObject({ total: 1, passed: 1, errored: 0 });
    const [req] = result.requests;
    expect(req?.status).toBe(101);
    expect(req?.streamEvents?.some((e) => e.event === 'message' && e.data === 'hello')).toBe(true);
    expect(req?.assertions?.map((a) => [a.name, a.passed])).toEqual([['upgraded', true]]);
    expect(upgradeHeaders.at(-1)?.['x-run']).toBe('run-42');
  });

  it("applies inherited collection auth and the item's own auth to the handshake (#894)", async () => {
    const authed = (itemAuth: string) => `opencollection: "1.0.0"
info:
  name: WS auth
bundled: true
request:
  auth:
    type: bearer
    token: "{{tok}}"
items:
  - info:
      type: websocket
      name: Authed
    websocket:
      url: ws://127.0.0.1:${port}/?at=10:30&room=1
${itemAuth}`;
    const run = async (name: string, itemAuth: string) => {
      const file = join(dir, name);
      await writeFile(file, authed(itemAuth), 'utf8');
      const sink = collect();
      const before = upgradeHeaders.length;
      await runCollection(
        file,
        {
          envVars: { tok: 'col-token' },
          bail: false,
          timeoutMs: 2000,
          allowLocalhost: true,
          wsDurationMs: 1000,
          wsMaxMessages: 1,
        },
        sink.reporter
      );
      return { req: sink.result().requests[0], sent: upgradeHeaders.slice(before) };
    };

    const inherited = await run('inherit.yaml', '');
    expect(inherited.req?.status).toBe(101);
    expect(inherited.sent.at(-1)?.authorization).toBe('Bearer col-token');

    const own = await run(
      'own.yaml',
      '      auth:\n        type: apikey\n        key: X-Key\n        value: own-key\n        placement: header\n'
    );
    expect(own.sent.at(-1)?.['x-key']).toBe('own-key');
    expect(own.sent.at(-1)?.authorization).toBeUndefined();

    await run(
      'query.yaml',
      '      auth:\n        type: apikey\n        key: room\n        value: a+b\n        placement: query\n'
    );
    expect(upgradeUrls.at(-1)).toBe('/?at=10:30&room=a%2Bb');

    const refused = await run(
      'wsse.yaml',
      '      auth:\n        type: wsse\n        username: u\n        password: p\n'
    );
    expect(refused.req?.passed).toBe(false);
    expect(refused.req?.errorMessage).toMatch(/WSSE auth can't be applied to WebSocket/);
    expect(refused.sent).toEqual([]);
  });

  it('refuses a loopback target without --allow-localhost (SSRF guard)', async () => {
    const file = join(dir, 'ssrf.yaml');
    await writeFile(file, collection(`ws://127.0.0.1:${port}`), 'utf8');
    const sink = collect();
    const before = upgradeHeaders.length;
    await runCollection(
      file,
      { envVars: { runId: 'x' }, bail: false, timeoutMs: 2000, allowLocalhost: false },
      sink.reporter
    );
    const [req] = sink.result().requests;
    expect(req?.passed).toBe(false);
    expect(req?.errorMessage).toMatch(/Invalid URL/);
    expect(upgradeHeaders.length).toBe(before);
  });
});
