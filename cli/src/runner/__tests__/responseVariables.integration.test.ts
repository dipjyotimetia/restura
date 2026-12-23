import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCollection } from '../runner';

/** A collection as Bruno saves it (OpenCollection YAML), chained with no script. */

let server: Server;
let tmp: string;
let port: number;
const authorizations: Array<string | undefined> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/me') authorizations.push(req.headers.authorization);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/login' ? { data: { token: 'tok-9' } } : {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  tmp = await mkdtemp(join(tmpdir(), 'restura-response-vars-'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(tmp, { recursive: true, force: true });
});

describe('response variables in restura run', () => {
  it('sends a value from one response in the next request and reports one it could not set', async () => {
    const file = join(tmp, 'bruno.yml');
    await writeFile(
      file,
      `opencollection: '1.0.0'
info: { name: Chain }
bundled: true
items:
  - info: { type: http, name: Login }
    http: { method: POST, url: 'http://127.0.0.1:${port}/login' }
    runtime:
      actions:
        - type: set-variable
          phase: after-response
          selector: { expression: res.body.data.token, method: jsonq }
          variable: { name: token, scope: runtime }
        - type: set-variable
          phase: after-response
          selector: { expression: res.body.nope, method: jsonq }
          variable: { name: absent, scope: runtime }
  - info: { type: http, name: Me }
    http:
      method: GET
      url: 'http://127.0.0.1:${port}/me'
      headers: [{ name: Authorization, value: 'Bearer {{token}}' }]
`
    );
    const result = await runCollection(
      file,
      { bail: false, timeoutMs: 5000, allowLocalhost: true, envVars: {} },
      { onEnd() {} }
    );
    expect(authorizations).toEqual(['Bearer tok-9']);
    expect(result.summary).toMatchObject({ total: 2, passed: 2 });
    const lines = result.requests[0]?.consoleLogs ?? [];
    expect(lines.map((l) => l.message)).toEqual([
      'Response variable "absent" was not set: the expression found no value',
    ]);
  });

  it('a failed connection leaves the value an earlier response set', async () => {
    const file = join(tmp, 'unreachable.yml');
    const actions = `runtime: { actions: [{ type: set-variable, phase: after-response, selector: { expression: "'v' + res.status", method: jsonq }, variable: { name: token, scope: runtime } }] }`;
    await writeFile(
      file,
      `opencollection: '1.0.0'
info: { name: Unreachable }
bundled: true
items:
  - info: { type: http, name: Login }
    http: { method: POST, url: 'http://127.0.0.1:${port}/login' }
    ${actions}
  - info: { type: http, name: Down }
    http: { method: GET, url: 'http://127.0.0.1:1/' }
    ${actions}
  - info: { type: http, name: Me }
    http:
      method: GET
      url: 'http://127.0.0.1:${port}/me'
      headers: [{ name: Authorization, value: 'Bearer {{token}}' }]
`
    );
    const run = { bail: false, timeoutMs: 5000, allowLocalhost: true, envVars: {} };
    const result = await runCollection(file, run, { onEnd() {} });
    expect(result.requests[1]?.passed).toBe(false);
    expect(authorizations.at(-1)).toBe('Bearer v200');
  });
});
