import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendRequest } from '../../src/offering3_codelens/sendInspect';
import { listEnvironments } from '../../src/workspace/environments';

let root: string;
let server: Server;

const write = (path: string, text: string): string => {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      const { authorization } = req.headers;
      res.end(JSON.stringify({ method: req.method, url: req.url, authorization, body }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  root = mkdtempSync(join(tmpdir(), 'restura-send-'));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  write(
    'opencollection.yml',
    `opencollection: "1.0.0"
info: { name: T }
config:
  environments:
    - name: default
      variables:
        - { name: base, value: "${base}" }
        - { name: who, value: root }
        - { name: token, secret: true }
request:
  auth: { type: bearer, token: "{{token}}" }
`
  );
  write(
    'users/_folder.yaml',
    `info: { name: Users }
request:
  auth: { type: basic, username: "{{who}}", password: pw }
  variables: [{ name: who, value: folder }]
`
  );
});

afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

async function send(path: string, text: string, envFile = '') {
  const outcome = await sendRequest(write(path, text), text, {
    allowLocalhost: true,
    allowPrivateIPs: false,
    envFile,
  });
  if (!outcome.ok) throw new Error(outcome.error);
  return { echo: JSON.parse(outcome.response.body), warnings: outcome.warnings };
}

const get = `info: { type: http, name: Get }
http: { method: GET, url: "{{base}}/x/{{who}}" }
`;

describe('sendRequest', () => {
  it('inherits the collection auth, with secrets from the env file', async () => {
    const env = write('env.yaml', 'token: 0123\nwho: env\n');
    const { echo, warnings } = await send('get.yaml', get, env);
    expect(echo).toMatchObject({ url: '/x/root', authorization: 'Bearer 0123' });
    expect(warnings).toEqual([]);
  });

  it('prefers the nearest folder for auth and variables', async () => {
    const { echo } = await send('users/get.yaml', get);
    expect(echo).toMatchObject({
      url: '/x/folder',
      authorization: `Basic ${Buffer.from('folder:pw').toString('base64')}`,
    });
  });

  const withAuth = (auth: string) => get.replace('{{who}}"', `{{who}}", auth: ${auth}`);

  it('sends "No Auth" on the request or its folder without the auth above it', async () => {
    const { echo } = await send('users/open.yaml', withAuth('{ type: none }'));
    expect(echo.authorization).toBeUndefined();
    write('open/_folder.yaml', 'info: { name: Open }\nrequest: { auth: { type: none } }\n');
    expect((await send('open/get.yaml', get)).echo.authorization).toBeUndefined();
    const inherits = await send('users/inherit.yaml', withAuth('inherit'));
    expect(inherits.echo.authorization).toMatch(/^Basic /);
  });

  it('refuses an auth type Restura does not support', async () => {
    write(
      'signed/_folder.yaml',
      'info: { name: Signed }\nrequest: { auth: { type: none, unsupported: hawk } }\n'
    );
    await expect(send('signed/get.yaml', get)).rejects.toThrow(/auth type "hawk"/);
  });

  it('names a variable without a value and the scripts it does not run', async () => {
    const script = 'runtime: { scripts: [{ type: tests, code: "x" }] }\n';
    const { warnings } = await send('get2.yaml', `${get}${script}`);
    expect(warnings).toEqual([
      expect.stringContaining('No value for {{token}}'),
      expect.stringContaining('does not run scripts'),
    ]);
  });

  it('reports an unreadable env file and still sends', async () => {
    const { warnings } = await send('users/get3.yaml', get, join(root, 'missing.json'));
    expect(warnings).toEqual([expect.stringContaining('restura.env')]);
  });

  it('sends a GraphQL request with its variables', async () => {
    const { echo } = await send(
      'users/me.yaml',
      `info: { type: graphql, name: Me }
graphql:
  url: "{{base}}/graphql"
  body:
    query: "query Me($n: String) { me(n: $n) }"
    variables: '{"n": "{{who}}"}'
`
    );
    expect(echo).toMatchObject({ method: 'POST', url: '/graphql' });
    expect(JSON.parse(echo.body)).toMatchObject({
      query: 'query Me($n: String) { me(n: $n) }',
      variables: { n: 'folder' },
    });
  });

  it('sends a GraphQL GET in the URL and refuses a mutation there', async () => {
    const doc = (query: string) => `info: { type: graphql, name: Q }
graphql: { method: GET, url: "{{base}}/graphql", query: "${query}", variables: '{"s":"a&b#c+d=e %41"}' }
`;
    const { echo } = await send('users/q.yaml', doc('{ me }'));
    const { searchParams } = new URL(echo.url, 'http://x');
    expect(searchParams.get('query')).toBe('{ me }');
    expect(JSON.parse(searchParams.get('variables') ?? '')).toEqual({ s: 'a&b#c+d=e %41' });
    await expect(send('users/m.yaml', doc('mutation { go }'))).rejects.toThrow();
  });

  it('puts variables into a GraphQL POST once, escaped', async () => {
    const env = write('q.env.json', JSON.stringify({ a: '{{b}}', b: 'x"y' }));
    const doc = `info: { type: graphql, name: P }
graphql: { method: POST, url: "{{base}}/graphql", query: "{ me }", variables: '{"s":"{{a}}","t":"{{b}}"}' }
`;
    const { echo } = await send('p.yaml', doc, env);
    expect(JSON.parse(echo.body).variables).toEqual({ s: '{{b}}', t: 'x"y' });
  });

  it('names a missing variable wherever it is used', async () => {
    const { warnings } = await send(
      'x.yaml',
      `info: { type: http, name: X }
http:
  method: GET
  url: "{{base}}/:id"
  params:
    - { name: q, value: "{{inQuery}}" }
    - { name: id, value: "{{inPath}}", type: path }
    - { name: off, value: "{{unused}}", disabled: true }
  auth: { type: basic, username: u, password: "{{inAuth}}" }
`
    );
    const text = warnings.join();
    for (const name of ['inQuery', 'inPath', 'inAuth']) expect(text).toContain(`{{${name}}}`);
    expect(text).not.toContain('unused');
  });

  it('reads the env file as the CLI does', async () => {
    process.env.RESTURA_SEND_TEST = 'from-shell';
    const env = write(
      'my.env.yaml',
      'a: 012\nb: null\nc: ${RESTURA_SEND_TEST}\nd: ${RESTURA_SEND_UNSET}\n'
    );
    const doc = `info: { type: http, name: E }
http: { method: POST, url: "{{base}}/", body: { raw: { format: text, value: "{{a}} {{b}} {{c}}" } } }
`;
    const { echo, warnings } = await send('e.yaml', doc, env);
    delete process.env.RESTURA_SEND_TEST;
    expect(echo.body).toBe('012 {{b}} from-shell');
    expect(warnings.join()).toContain('RESTURA_SEND_UNSET');
  });

  it('uses the picked environment, after the ones it extends', async () => {
    const picked = 'opencollection: "1.0.0"\ninfo: { name: P }\n';
    const envs = [
      ['dev', '{ name: a, value: dev }, { name: b, value: dev }'],
      ['base', '{ name: a, value: base }, { name: b, value: base }'],
      ['staging', '{ name: a, value: staging }'],
    ].map(
      ([name, variables]) =>
        `    - name: ${name}\n      variables: [${variables}]${name === 'staging' ? '\n      extends: base' : ''}\n`
    );
    write('picked/opencollection.yml', `${picked}config:\n  environments:\n${envs.join('')}`);
    const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const text = `info: { type: http, name: E }\nhttp: { method: GET, url: "${root}/{{a}}/{{b}}" }\n`;
    const path = write('picked/e.yaml', text);
    const urlWith = async (environment?: string) => {
      const options = { allowLocalhost: true, allowPrivateIPs: false, envFile: '', environment };
      const outcome = await sendRequest(path, text, options);
      return outcome.ok ? JSON.parse(outcome.response.body).url : outcome.error;
    };
    expect(await urlWith()).toBe('/dev/dev');
    expect(await urlWith('staging')).toBe('/staging/base');
    expect(await urlWith('gone')).toBe('/dev/dev');
    expect(listEnvironments(join(path, '..'))).toEqual({
      names: ['dev', 'base', 'staging'],
      fallback: 'dev',
    });
  });

  it('keeps the collection variables of a `default` entry whatever is picked', async () => {
    const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    write(
      'both/opencollection.yml',
      `opencollection: "1.0.0"
info: { name: B }
config:
  environments:
    - name: default
      variables: [{ name: a, value: collection }]
    - name: staging
      variables: [{ name: a, value: staging }, { name: b, value: staging }, { name: c, value: staging }]
`
    );
    const text = `info: { type: http, name: E }\nhttp: { method: GET, url: "${root}/{{a}}/{{b}}/{{c}}" }\n`;
    const path = write('both/e.yaml', text);
    const outcome = await sendRequest(path, text, {
      allowLocalhost: true,
      allowPrivateIPs: false,
      envFile: write('both.env.json', '{"a":"file","b":"file"}'),
      environment: 'staging',
    });
    expect(outcome.ok && JSON.parse(outcome.response.body).url).toBe('/collection/file/staging');
    expect(listEnvironments(join(path, '..'))).toEqual({ names: ['staging'] });
  });
});
