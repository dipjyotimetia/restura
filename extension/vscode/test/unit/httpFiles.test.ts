import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runViaShell } from '../../src/offering2_test/shellRunner';
import {
  httpDocumentIssues,
  openHttpDocument,
  planAtLine,
} from '../../src/offering4_http/httpDocument';
import {
  expandHttpFileEnvironment,
  findHttpEnvironmentFile,
  listHttpEnvironments,
  loadHttpFileEnvironment,
} from '../../src/offering4_http/httpEnvironment';
import {
  type HttpSendOptions,
  machineReads,
  ResponseMemory,
  sendHttpFileRequest,
} from '../../src/offering4_http/httpSend';

let root: string;
let server: Server;
let host: string;
let received: Array<{ url: string; headers: IncomingHttpHeaders; body: string }>;

const write = (path: string, text: string): string => {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'restura-http-'));
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ url: req.url ?? '', headers: req.headers, body });
      res.setHeader('content-type', 'application/json').end('{"token":"t1"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  received = [];
});
afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

const noEnvironment = { variables: {}, secrets: [], unusable: {} };

/** Sends from text that was never saved. */
async function send(text: string, line: number, options: Partial<HttpSendOptions> = {}) {
  const document = await openHttpDocument(
    join(root, 'api/a.http'),
    text.replaceAll('HOST', host),
    root
  );
  const plan = planAtLine(document, line);
  if (!plan) throw new Error('no request');
  return sendHttpFileRequest(document, plan, {
    allowLocalhost: true,
    allowPrivateIPs: false,
    environment: noEnvironment,
    allowedNames: new Set(),
    responses: new ResponseMemory(),
    ...options,
  });
}

describe('Send', () => {
  beforeAll(() => {
    write('api/a.http', '');
    write('body.txt', 'from the workspace');
    write('api/.env', 'KEY=s3cr3t');
  });

  it('sends the request at a line, with its variables, files and credentials', async () => {
    const outcome = await send(
      '@base = {{h}}/v1\n@h = HOST\nGET {{base}}/first\n###\nPOST {{base}}/x\nAuthorization: Basic me pw\n\n< ./body.txt',
      6
    );
    expect(outcome).toMatchObject({ ok: true, response: { status: 200 } });
    expect(received).toMatchObject([
      {
        url: '/v1/x',
        body: 'from the workspace',
        headers: { authorization: `Basic ${btoa('me:pw')}` },
      },
    ]);
  });

  it('answers a Digest challenge instead of leaving the auth out', async () => {
    const outcome = await send('GET HOST/d\nAuthorization: Digest me pw', 1);
    expect(outcome.ok).toBe(true);
    expect(received[0]?.headers.authorization).toBeUndefined();
  });

  it('needs the earlier response, and keeps it for the next reading of the file', async () => {
    const text =
      '# @name login\nPOST HOST/login\n###\nGET HOST/me\nX-T: {{login.response.body.$.token}}';
    const responses = new ResponseMemory();
    const first = await send(text, 4, { responses });
    expect(first).toMatchObject({ ok: false, sendFirst: { name: 'login' } });
    expect(received).toEqual([]);
    await send(text, 2, { responses });
    expect((await send(`# more\n${text}`, 5, { responses })).ok).toBe(true);
    expect(received.at(-1)?.headers['x-t']).toBe('t1');
  });

  it('forgets an answer when the next try gets none', async () => {
    const responses = new ResponseMemory();
    const text = '# @name a\nGET HOST/a\n###\nGET HOST/{{a.response.body.token}}';
    await send(text, 2, { responses });
    await send(text.replace('HOST', 'http://127.0.0.1:1'), 2, { responses });
    expect(await send(text, 4, { responses })).toMatchObject({ sendFirst: { name: 'a' } });
  });

  it.each([
    ['WEBSOCKET HOST', /^line 1: WEBSOCKET/],
    ['< {% pm.variables.set("a", "1") %}\nGET HOST', /pre-request script/],
    ['GET HOST/{{$dotenv KEY}}', /may not read KEY/],
    ['GET {{nope}}/x', /\{\{nope\}\} has no value/],
    ['POST HOST\n\n< ../../x', /outside/],
  ])('does not send %j', async (text, reason) => {
    const outcome = await send(text, 1);
    expect(outcome.ok ? '' : outcome.error).toMatch(reason);
    expect(received).toEqual([]);
  });

  it('reads allowed names and hides their value', async () => {
    const text = 'GET HOST/x?k={{$dotenv KEY}}\n\n> {% client.test() %}';
    const outcome = await send(text, 1, { allowedNames: new Set(['KEY']) });
    expect(received[0]?.url).toBe('/x?k=s3cr3t');
    expect(outcome).toMatchObject({ ok: true, url: `${host}/x?k=[redacted]` });
    expect(outcome.warnings[0]).toMatch(/^line 3: /);
  });

  it('asks for the machine only when the environment does not answer', async () => {
    const document = await openHttpDocument(
      join(root, 'api/a.http'),
      '@k = {{$processEnv A}}\nGET {{k}}/{{$dotenv B}}',
      root
    );
    const plan = document.plans[0];
    if (!plan) throw new Error('no plan');
    expect(
      machineReads(plan, {})
        .map((r) => r.name)
        .sort()
    ).toEqual(['A', 'B']);
    expect(machineReads(plan, { k: 'x' }).map((r) => r.name)).toEqual(['B']);
  });
});

describe('environments', () => {
  it('come from the nearest file inside the workspace', async () => {
    write('http-client.env.json', '{"dev":{"h":"root"}}');
    const file = findHttpEnvironmentFile(join(root, 'api/deep/a.http'), root);
    expect(file).toBe(join(root, 'http-client.env.json'));
    write('api/http-client.env.json', '{"dev":{"h":"${HOME}"},"qa":{}}');
    write('api/http-client.private.env.json', '{"dev":{"pw":"hidden"}}');
    const nearest = findHttpEnvironmentFile(join(root, 'api/deep/a.http'), root) ?? '';
    expect(nearest).toBe(join(root, 'api/http-client.env.json'));
    expect(findHttpEnvironmentFile(join(root, 'api/a.http'), join(root, 'api'))).toBe(nearest);
    expect(await listHttpEnvironments(nearest)).toEqual(['dev', 'qa']);
    expect(await loadHttpFileEnvironment(nearest, 'dev')).toMatchObject({
      variables: { h: '${HOME}', pw: 'hidden' },
      secrets: ['hidden'],
    });
    expect((await loadHttpFileEnvironment(nearest, undefined)).variables).toEqual({});
  });
  it('take nothing from the machine or from outside, whatever the shape', async () => {
    const file = write('evil/http-client.env.json', '{"x":"${HOME}"}');
    await expect(loadHttpFileEnvironment(file, undefined, root)).rejects.toThrow('named');
    rmSync(file);
    symlinkSync(join(root, 'http-client.env.json'), file);
    await expect(listHttpEnvironments(file, join(root, 'evil'))).rejects.toThrow('outside');
    expect(await listHttpEnvironments(file, root)).toEqual(['dev']);
  });
  it('are not looked for above it', () => {
    rmSync(join(root, 'api/http-client.env.json'));
    expect(findHttpEnvironmentFile(join(root, 'api/a.http'), join(root, 'api'))).toBeUndefined();
  });
});

it('lists a problem that several requests share once', () => {
  const issues = httpDocumentIssues(
    'a.http',
    '@a = {{$aadToken}}\nGET http://x/{{a}}\n###\nGET http://x/{{a}}\n\n> ./h.js'
  );
  expect(issues.map(({ line, effect }) => [line, effect])).toEqual([
    [1, 'blocks'],
    [6, 'note'],
  ]);
});

describe('the CLI', () => {
  const options = { allowLocalhost: true, allowPrivateIPs: false, lines: [3, 9] };
  const cli = (code: string) => {
    const path = write('cli.cjs', code);
    chmodSync(path, 0o755);
    return { cliCommand: { command: process.execPath, args: [path] }, collectionDir: 'a.http' };
  };

  it('is given the lines, the environment and the allowed names', async () => {
    const result = await runViaShell({
      ...options,
      ...cli(
        `const a = process.argv.slice(2);
         require('fs').writeFileSync(a.find((x) => x.startsWith('json=')).slice(5), JSON.stringify({ requests: [], args: a, cwd: process.cwd() }));`
      ),
      cwd: root,
      envFile: 'e.json',
      envName: 'dev',
      allowEnv: ['A', 'B'],
    });
    const { args, cwd } = result as unknown as { args: string[]; cwd: string };
    expect(args.slice(6)).toEqual([
      '--allow-localhost',
      '--env',
      'e.json',
      '--env-name=dev',
      '--line=3',
      '--line=9',
      '--allow-env=A,B',
    ]);
    expect(cwd.endsWith(root.split('/').at(-1) ?? '')).toBe(true);
  });

  it('is named as too old when it does not know the format', async () => {
    const old = cli(`console.error("error: unknown option '--line=3'"); process.exit(1);`);
    await expect(runViaShell({ ...options, ...old })).rejects.toThrow('too old for .http files');
  });
});

it('contributes the language, the activation and the setting', () => {
  const manifest = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
  expect(manifest.contributes.languages).toMatchObject([
    { id: 'http', extensions: ['.http', '.rest'] },
  ]);
  expect(manifest.activationEvents).toContain('workspaceContains:**/*.{http,rest}');
  expect(manifest.contributes.configuration.properties['restura.httpFiles'].default).toBe('auto');
});

it('reads nothing from the machine for a flat environment file before it is allowed', async () => {
  const file = write('flat/ci.json', '{"t": "a-${RESTURA_TEST_TOKEN}-${RESTURA_TEST_UNSET}"}');
  vi.stubEnv('RESTURA_TEST_TOKEN', 'sekrit');
  try {
    const loaded = await loadHttpFileEnvironment(file, undefined);
    expect(JSON.stringify(loaded)).not.toContain('sekrit');
    expect(loaded.machineNames).toEqual(['RESTURA_TEST_TOKEN', 'RESTURA_TEST_UNSET']);
    expect(expandHttpFileEnvironment(loaded)).toMatchObject({
      variables: { t: 'a-sekrit-' },
      secrets: ['sekrit'],
      warnings: [expect.stringContaining('RESTURA_TEST_UNSET')],
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each(['json', 'yaml'])(
  'refuses a flat .%s environment file outside the workspace that chose it',
  async (type) => {
    const file = write(`outside/flat.${type}`, '{"t": "x"}');
    write('inside/a.http', '');
    const load = (workspace?: string) => loadHttpFileEnvironment(file, undefined, workspace);
    await expect(load(join(root, 'inside'))).rejects.toThrow('outside');
    expect((await load(root)).variables).toEqual({ t: 'x' });
    expect((await load()).variables).toEqual({ t: 'x' });
  }
);
