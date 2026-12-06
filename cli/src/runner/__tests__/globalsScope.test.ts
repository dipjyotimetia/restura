import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { internalToOC } from '@shared/opencollection/from-internal';
import { serializeOpenCollectionYAML } from '@shared/opencollection/serializer';
import type { Collection, HttpRequest } from '@shared/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Reporter } from '../../reporters/types';
import { runCollection } from '../runner';

/**
 * `--globals` values are the run's `pm.globals` scope, as the app's globals are:
 * a `pm.globals.set` on a key loaded from the globals file reaches the send
 * (it is not mistaken for a higher-precedence value shadowing the global).
 */

let server: Server;
let baseUrl: string;
let tmp: string;
const seen: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tmp = await mkdtemp(join(tmpdir(), 'restura-globals-'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

class Quiet implements Reporter {
  onEnd(): void {}
}

function http(id: string, path: string, preRequestScript?: string): HttpRequest {
  return {
    id,
    name: id,
    type: 'http',
    method: 'GET',
    url: `${baseUrl}${path}`,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...(preRequestScript ? { preRequestScript } : {}),
  } as HttpRequest;
}

async function run(requests: HttpRequest[], globals: Record<string, string>) {
  seen.length = 0;
  const file = join(tmp, `c-${Math.random().toString(36).slice(2)}.yml`);
  const collection = {
    id: 'c',
    name: 'Globals',
    items: requests.map((request) => ({
      id: request.id,
      name: request.name,
      type: 'request',
      request,
    })),
  } as Collection;
  await writeFile(file, serializeOpenCollectionYAML(internalToOC(collection)), 'utf-8');
  // As `restura run --globals` builds it: globals under the (empty) env file.
  return runCollection(
    file,
    {
      bail: false,
      timeoutMs: 5000,
      allowLocalhost: true,
      envVars: { ...globals },
      environmentVars: {},
      globalsVars: globals,
    },
    new Quiet()
  );
}

describe('CLI --globals scope', () => {
  it('a pm.globals.set on a key from --globals reaches the send', async () => {
    const result = await run([http('set', '/{{token}}', "pm.globals.set('token', 'fresh');")], {
      token: 'stale',
    });
    expect(result.requests[0]?.passed).toBe(true);
    expect(seen).toEqual(['/fresh']);
  });

  it('pm.globals.get reads the --globals file and sees earlier writes in the run', async () => {
    await run(
      [
        http('read', '/{{seen}}', "pm.variables.set('seen', pm.globals.get('token'));"),
        http('write', '/w', "pm.globals.set('token', 'next');"),
        http('reread', '/{{seen}}', "pm.variables.set('seen', pm.globals.get('token'));"),
      ],
      { token: 'stale' }
    );
    expect(seen).toEqual(['/stale', '/w', '/next']);
  });
});
