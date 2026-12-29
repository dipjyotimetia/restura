import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompositeReporter } from '../../reporters/composite';
import { JsonReporter } from '../../reporters/json';
import { loadCollection } from '../collectionLoader';
import { type RunOptions, runCollection } from '../runner';

interface Received {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let server: Server;
let host: string;
let dir: string;
let received: Received[];
let stderr: string;
let logins: number;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const { method = '', url = '', headers } = req;
      received.push({ method, url, headers, body: Buffer.concat(chunks).toString() });
      if (url.startsWith('/login')) {
        logins += 1;
        const failed = url.includes('once') && logins > 1;
        res.writeHead(failed ? 401 : 200, { 'x-trace': `t${logins}`, 'set-cookie': 'sid=1' });
        res.end(failed ? '{}' : `{"token":"tok${logins}","user":{"id":7}}`);
      } else if (url.startsWith('/moved')) {
        res.writeHead(302, { location: '/elsewhere' }).end();
      } else {
        res.end('ok');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'restura-http-file-'));
  received = [];
  stderr = '';
  logins = 0;
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    stderr += String(text);
    return true;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

async function run(source: string, options: Partial<RunOptions> = {}) {
  const file = join(dir, 'api.http');
  await writeFile(file, source.replaceAll('HOST', host));
  const result = await runCollection(
    file,
    { envVars: {}, bail: false, timeoutMs: 3000, allowLocalhost: true, ...options },
    new CompositeReporter([new JsonReporter(join(dir, 'report.json'))])
  );
  const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
  return { result, report, errors: result.requests.map((r) => r.errorMessage) };
}
const urls = () => received.map(({ url }) => url);

describe('restura run api.http', () => {
  it('sends what the file says and reports lines', async () => {
    const { report, result } = await run(
      [
        '@base = {{host}}/v1',
        '@host = HOST',
        '# @name one',
        'POST {{base}}/items?q=a%20b HTTP/1.1',
        '# Accept: text/plain',
        'Content-Type: application/json',
        'X-N: {{$randomInt 5 6}}',
        '',
        '{"id": "{{$guid}}"}',
        '> {% client.test("x") %}',
        '###',
        'WEBSOCKET {{base}}',
        '### raw',
        '{{base}}/raw',
      ].join('\n')
    );
    expect(result.requests[0]?.errorMessage).toBeUndefined();
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ method: 'POST', url: '/v1/items?q=a%20b' });
    expect(received[0]?.headers['x-n']).toBe('5');
    expect(received[0]?.headers.accept).not.toBe('text/plain');
    expect(received[0]?.body).toMatch(/^\{"id": "[0-9a-f-]{36}"\}$/);
    expect(result.summary).toMatchObject({ total: 3, passed: 2, notSent: 1 });
    expect(report.requests.map((r: { line: number }) => r.line)).toEqual([4, 12, 14]);
    expect(report.requests[1].errorMessage).toMatch(/^line 12: WEBSOCKET/);
    expect(report.httpFileReport.entries).toMatchObject([
      { line: 10, request: 'one', effect: 'note', kind: 'response-handler' },
      { line: 12, effect: 'blocks', kind: 'protocol' },
    ]);
    expect(stderr).toMatch(/^note: line 10: .*\n$/);
    const schema = await readFile(
      join(__dirname, '../../../../docs/cli/run-result.schema.json'),
      'utf8'
    );
    const validate = new Ajv2020({ strict: false }).compile(JSON.parse(schema));
    expect(validate(report), JSON.stringify(validate.errors)).toBe(true);
  });

  it('makes a new value for each place of a helper', async () => {
    await run('GET HOST/{{$guid}}/{{$guid}}');
    const [, a, b] = urls()[0]?.split('/') ?? [];
    expect(a).not.toBe(b);
  });

  it('runs GraphQL, credentials and files', async () => {
    await writeFile(join(dir, 'raw.txt'), 'as {{it}} is');
    await writeFile(join(dir, 'vars.txt'), 'for {{who}}');
    await run(
      [
        '@who = Ada',
        'GRAPHQL HOST/graphql',
        '',
        'query Q($n: Int) { a(n: $n) }',
        '',
        '{"n": 1, "who": "{{who}}"}',
        '###',
        'GET HOST/basic',
        'Authorization: Basic me secret',
        '###',
        'POST HOST/raw',
        '',
        '< ./raw.txt',
        '###',
        'POST HOST/vars',
        '',
        '<@ ./vars.txt',
      ].join('\n')
    );
    expect(JSON.parse(received[0]?.body ?? '')).toMatchObject({
      query: 'query Q($n: Int) { a(n: $n) }',
      variables: { n: 1, who: 'Ada' },
    });
    expect(received[1]?.headers.authorization).toBe(`Basic ${btoa('me:secret')}`);
    expect(received.slice(2).map((r) => r.body)).toEqual(['as {{it}} is', 'for Ada']);
  });

  it('passes a 3xx only when the file asked not to follow it', async () => {
    const { result } = await run('# @no-redirect\nGET HOST/moved');
    expect(result.requests[0]).toMatchObject({ status: 302, passed: true });
    expect(urls()).toEqual(['/moved']);
  });

  it('names --allow-localhost when that is what is missing', async () => {
    const { errors } = await run('GET HOST/x', { allowLocalhost: false, maxResponseBytes: 1e6 });
    expect(errors[0]).toContain('--allow-localhost');
  });

  it('refuses a file without requests, and other uses of the format', async () => {
    await expect(run('@a = 1\n')).rejects.toThrow('No requests found in api.http');
    await expect(loadCollection(join(dir, 'api.http'))).rejects.toThrow('restura run');
  });
});

describe('variables', () => {
  const source = '@host = HOST\n@who = file\nGET {{host}}/{{who}}';
  it.each([
    [{}, '/file'],
    [
      { globalsVars: { who: 'globals' }, envVars: { who: 'globals' }, environmentVars: {} },
      '/file',
    ],
    [{ envVars: { who: 'env' }, environmentVars: { who: 'env' } }, '/env'],
    [{ envVars: { who: 'env' }, overrideVars: { who: 'flag' } }, '/flag'],
    [{ overrideVars: { who: 'flag' }, iterations: [{ who: 'row' }] }, '/row'],
  ])('%j sends %s', async (options, path) => {
    await run(source, options);
    expect(urls()).toEqual([path]);
    expect(stderr.includes('@who is not used')).toBe(path !== '/file');
  });

  it('let a script win, also over what a variable is made of', async () => {
    await run(
      '@base = HOST/{{who}}\n@who = file\n< {% pm.variables.set("who", "script") %}\nGET {{base}}'
    );
    expect(urls()).toEqual(['/script']);
  });

  it('stay out of pm.environment', async () => {
    const { result } = await run(
      `${source}\n\n> {% pm.test("none", () => pm.expect(pm.environment.get("who")).to.equal(undefined)); pm.test("read", () => pm.expect(pm.variables.get("who")).to.equal("file")) %}`
    );
    expect(result.requests[0]?.assertions).toMatchObject([{ passed: true }, { passed: true }]);
  });

  it('go out as written without a value, with a note', async () => {
    await run('GET HOST/x\nX-A: {{nope}}');
    expect(received[0]?.headers['x-a']).toBe('{{nope}}');
    expect(stderr).toContain('note: line 1: {{nope}} has no value');
  });
});

describe('values from an earlier response', () => {
  const chain = (login = '/login') =>
    [
      '@token = {{login.response.body.$.token}}',
      '# @name login',
      `GET HOST${login}`,
      '### other',
      'GET HOST/other',
      '### get',
      'GET HOST/users/{{login.response.body.$.user.id}}',
      'Authorization: Bearer {{token}}',
      'X-Trace: {{login.response.headers.X-Trace}}',
    ].join('\n');

  it('fill the request and note the missing cookie', async () => {
    await run(chain());
    expect(received[2]).toMatchObject({
      url: '/users/7',
      headers: { authorization: 'Bearer tok1', 'x-trace': 't1' },
    });
    expect(stderr).toContain('set a cookie');
  });

  it('never come from the iteration before', async () => {
    const { errors } = await run(chain('/login?once'), { iterations: [{}, {}] });
    expect(errors[5]).toBe('not sent: login returned no value for $.user.id (status 401)');
    expect(urls().filter((url) => url.startsWith('/users'))).toEqual(['/users/7']);
  });

  it('bring the request they come from along with --line and --include', async () => {
    await run(chain(), { httpFile: { lines: [8] } });
    expect(urls()).toEqual(['/login', '/users/7']);
    received = [];
    await run(chain(), { filter: { include: ['get'] }, httpFile: { lines: [5] } });
    expect(urls()).toEqual(['/login', '/other', '/users/7']);
  });

  it('are not sent for when --exclude left their request out', async () => {
    const { errors } = await run(chain(), { filter: { exclude: ['login'] } });
    expect(errors).toEqual([undefined, 'not sent: it needs a response from login, left out here']);
  });

  it('are not fetched for a request that is not sent', async () => {
    const login = '# @name login\nGET HOST/login\n###\n';
    const signed = `${login}GET HOST/{{login.response.body.token}}\nAuthorization: AWS id key`;
    await run(signed, { httpFile: { lines: [4] } });
    const both = `${login}# @name other\nGET HOST/other\n###\nGET HOST/{{login.response.body.token}}/{{other.response.body.*}}`;
    await run(both, { filter: { exclude: ['other'] }, httpFile: { lines: [7] } });
    expect(urls()).toEqual([]);
  });

  it('need no login when the variable is set', async () => {
    const source = '@t = {{a.response.body.*}}\n# @name a\nGET HOST/a\n###\nGET HOST/{{t}}';
    await run(source, { overrideVars: { t: 'mine' }, httpFile: { lines: [5] } });
    expect(urls()).toEqual(['/mine']);
  });

  it('are missing when the login could not connect', async () => {
    const { errors } = await run(
      '# @name a\nGET http://127.0.0.1:1/\n###\nGET HOST/{{a.response.body.*}}'
    );
    expect(errors[1]).toContain('a has no response yet');
  });
});

describe('--line and --strict-import', () => {
  it('refuse a line without a request, and other formats', async () => {
    await expect(run('GET HOST/\n###\n', { httpFile: { lines: [9] } })).rejects.toThrow('--line 9');
    const yaml = join(dir, 'c.yaml');
    await writeFile(yaml, 'opencollection: "1.0.0"\ninfo: { name: x }\nbundled: true\nitems: []\n');
    const options = { envVars: {}, bail: false, timeoutMs: 1, allowLocalhost: true };
    await expect(
      runCollection(yaml, { ...options, httpFile: { lines: [1] } }, { onEnd: () => {} })
    ).rejects.toThrow('--line chooses requests of a .http file');
  });

  it('stop before sending for the chosen requests only', async () => {
    const source = 'GET HOST/a\n\n> ./h.js\n### b\nGET HOST/b';
    await expect(run(source, { strictImport: true })).rejects.toThrow('refusing to run');
    expect(received).toEqual([]);
    await run(source, { strictImport: true, httpFile: { lines: [5] } });
    expect(urls()).toEqual(['/b']);
  });
});

describe('the environment of the machine', () => {
  const source = 'GET HOST/x\nX-A: {{$processEnv KEY_A}}\nX-B: {{$dotenv KEY_B}}';
  it('is read only for allowed names', async () => {
    vi.stubEnv('KEY_A', 'aaaa');
    await writeFile(join(dir, '.env'), '# c\nexport KEY_B="b b" # note\n');
    expect((await run(source)).errors[0]).toContain('--allow-env KEY_A');
    expect(received).toEqual([]);
    const seen: string[] = [];
    await run(source, {
      httpFile: { allowEnv: ['KEY_A', 'KEY_B'], onSecret: (value) => seen.push(value) },
    });
    expect(received[0]?.headers).toMatchObject({ 'x-a': 'aaaa', 'x-b': 'b b' });
    expect(new Set(seen)).toEqual(new Set(['aaaa', 'b b']));
  });

  it('stops the send when the name is not set', async () => {
    const { errors } = await run(source, { httpFile: { allowEnv: ['KEY_A'] } });
    expect(errors[0]).toBe("not sent: KEY_A is not set in this machine's environment");
  });
});

describe('one pass', () => {
  it('sends a value as it came, and the query as the editor would', async () => {
    const { report } = await run('@q = a=1&b=2\nGET HOST/x?{{q}}{{more}}#top\nX-V: {{v}}', {
      environmentVars: { v: '{{$timestamp}}', more: '&c=3' },
    });
    expect(received[0]).toMatchObject({ url: '/x?a=1&b=2&c=3' });
    expect(received[0]?.headers['x-v']).toBe('{{$timestamp}}');
    expect(report.httpFileReport.entries[0].message).toContain('the value of {{v}}');
  });

  it('gives a script and the request the same generated value', async () => {
    await run(
      '@id = {{$guid}}\n< {% rs.variables.set("sig", "s-" + rs.variables.get("id")) %}\nGET HOST/x\nX-Id: {{id}}\nX-Sig: {{sig}}'
    );
    expect(received[0]?.headers['x-sig']).toBe(`s-${received[0]?.headers['x-id']}`);
  });
});

it('knows with --strict-import what would be refused later, and reports it without', async () => {
  const source = 'DELETE HOST/x\n###\nGET HOST/{{$processEnv KEY_A}}';
  await expect(run(source, { strictImport: true })).rejects.toThrow('1 thing');
  expect(received).toEqual([]);
  expect(stderr).toContain('blocked: line 3: the file reads KEY_A');
  const { report } = await run(source);
  expect(report.httpFileReport.entries).toMatchObject([{ line: 3, effect: 'blocks' }]);
});

describe('--strict-import before the run', () => {
  const strict = (source: string, options: Partial<RunOptions> = {}) =>
    run(`DELETE HOST/x\n###\n${source}`, { strictImport: true, ...options });

  it.each([
    ['GET HOST/x\nAuthorization: AWS id key', 'has to be signed'],
    ['GET HOST/x\nAuthorization: Basic {{creds}}', 'name and password'],
    ['GET HOST/{{typo}}', '{{typo}} has no value'],
    ["GET HOST/{{typo}}\n\n> {% rs.test('ok', () => {}) %}", '{{typo}} has no value'],
    ['GET http://{{typo}}/', 'blocked: line 3: {{typo}} has no value'],
  ])('stops for %s', async (source, reason) => {
    const environmentVars = { creds: 'me pw' };
    await expect(strict(source, { environmentVars })).rejects.toThrow('1 thing');
    expect(received).toEqual([]);
    expect(stderr).toContain(reason);
  });

  it('leaves open what an earlier response or a script gives', async () => {
    const login = '# @name login\nPOST HOST/login\n###\n';
    await strict(`${login}GET HOST/{{login.response.body.$.token}}`);
    await strict(
      '@creds = me pw\n< {% rs.variables.set("creds", "bWU6cHc=") %}\nGET HOST/\nAuthorization: Basic {{creds}}'
    );
    expect(received.at(-1)?.headers.authorization).toBe('Basic bWU6cHc=');
    await strict('< {% rs.variables.set("id", "7") %}\nGET HOST/{{id}}');
    expect(urls()).toContain('/tok1');
    expect(urls()).toContain('/7');
  });
});

it('does not say that a request went out when its host has no value', async () => {
  const { report, errors } = await run('GET http://{{nope}}/x');
  expect(errors[0]).toContain('{{nope}} has no value, and the address needs it');
  expect(JSON.stringify(report.httpFileReport.entries)).not.toContain('goes out');
});

it('looks ahead at a large file quickly', async () => {
  const many = (line: (i: number) => string) => Array.from({ length: 5000 }, (_, i) => line(i));
  const source = [...many((i) => `@v${i} = 1`), ...many(() => '###\nGET HOST/{{typo}}')].join('\n');
  const start = performance.now();
  await expect(run(source, { strictImport: true })).rejects.toThrow('5000 things');
  expect(performance.now() - start).toBeLessThan(8000);
});

it('does not say that a refused request went out', async () => {
  const { report } = await run('GET HOST/{{id}}', { allowLocalhost: false });
  expect(received).toEqual([]);
  expect(report.httpFileReport.entries).toEqual([]);
});
