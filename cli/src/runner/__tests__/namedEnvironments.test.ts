import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Reporter } from '../../reporters/types';
import { loadCollection } from '../collectionLoader';
import { type RunOptions, runCollection } from '../runner';

let server: Server;
let base: string;
let dir: string;
let seen: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req.url ?? '');
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  dir = await mkdtemp(join(tmpdir(), 'restura-named-'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

class Quiet implements Reporter {
  onEnd(): void {}
}

const ENVIRONMENTS = `
    - name: base
      variables: [{ name: a, value: base }, { name: b, value: base }, { name: off, value: base }]
    - name: staging
      extends: base
      variables:
        - { name: a, value: staging }
        - { name: off, value: staging, disabled: true }
        - { name: key, secret: true }
        - { name: own, value: staging }`;
const FIRST = (name: string) =>
  `\n    - name: ${name}\n      variables: [{ name: own, value: first }]`;

async function collection(name: string, environments: string, url: string, extra = '') {
  const file = join(dir, `${name}.yml`);
  await writeFile(
    file,
    `opencollection: "1.0.0"
info: { name: C }
bundled: true
config:
  environments:${environments}
${extra}items:
  - info: { name: R, type: http }
    http: { method: GET, url: "${base}${url}" }
`
  );
  return file;
}

async function run(file: string, options: Partial<RunOptions> = {}) {
  seen = [];
  const result = await runCollection(
    file,
    { envVars: {}, bail: false, timeoutMs: 2000, allowLocalhost: true, ...options },
    new Quiet()
  );
  return { url: seen[0], error: result.requests[0]?.errorMessage };
}

const URL_ALL = '/{{a}}/{{b}}/{{off}}/{{own}}';

it('uses the environment after the one it extends, under the collection variables', async () => {
  const file = await collection('order', FIRST('default') + ENVIRONMENTS, URL_ALL);
  expect((await run(file, { envName: 'staging' })).url).toBe('/staging/base/base/first');
  expect((await run(file, { envName: 'base' })).url).toBe('/base/base/base/first');
});

it('takes a first entry with another name for an environment only once one is chosen', async () => {
  const file = await collection('dev', FIRST('dev') + ENVIRONMENTS, '/{{own}}');
  expect((await run(file, { envName: 'staging' })).url).toBe('/staging');
  expect((await run(file, { envName: 'dev' })).url).toBe('/first');
  // As it always was: without a name the first entry beats the env file.
  expect((await run(file, { envVars: { own: 'file' } })).url).toBe('/first');
});

it('ranks it above --globals and below --env and --env-var', async () => {
  const file = await collection('rank', FIRST('default') + ENVIRONMENTS, '/{{a}}/{{b}}/{{off}}');
  const globalsVars = { a: 'globals', b: 'globals', off: 'globals' };
  const environmentVars = { b: 'file' };
  const options = {
    envName: 'staging',
    globalsVars,
    environmentVars,
    envVars: { ...globalsVars, ...environmentVars },
    overrideVars: { off: 'flag' },
  };
  expect((await run(file, options)).url).toBe('/staging/file/flag');
});

it('gives its values to pm.environment', async () => {
  const file = await collection('script', FIRST('default') + ENVIRONMENTS, '/{{seen}}');
  const text = (await import('node:fs/promises')).readFile;
  await writeFile(
    file,
    `${await text(file, 'utf-8')}    runtime:
      scripts:
        - type: before-request
          code: pm.variables.set('seen', pm.environment.get('a') + '-' + pm.environment.has('own'))
`
  );
  expect((await run(file, { envName: 'staging' })).url).toBe('/staging-true');
});

it('does not send a request without the value of a secret of the environment', async () => {
  const file = await collection('secret', FIRST('default') + ENVIRONMENTS, '/{{key}}');
  expect(await run(file, { envName: 'staging' })).toEqual({
    url: undefined,
    error: expect.stringContaining('secret variable "key" has no value'),
  });
  expect((await run(file, { envName: 'staging', envVars: { key: 'k' } })).url).toBe('/k');
});

it('refuses a private variable only of the environment in use', async () => {
  const file = await collection(
    'private',
    FIRST('default') + ENVIRONMENTS,
    '/{{mine}}',
    'extensions: { x-restura-private-variables: [{ environment: staging, names: [mine] }] }\n'
  );
  await expect(run(file, { envName: 'staging' })).rejects.toThrow('Private variable "mine"');
  expect((await loadCollection(file)).meta.privateVariableNames ?? []).toEqual([]);
});

it('names the environments when neither the collection nor the file has the name', async () => {
  const file = await collection('unknown', FIRST('default') + ENVIRONMENTS, '/');
  const options = { envName: 'qa', envNameProblem: '--env-name: e.json has no environment "qa"' };
  await expect(run(file, options)).rejects.toThrow(
    '--env-name: e.json has no environment "qa". The collection has: base, staging'
  );
  expect(seen).toEqual([]);
  // The env file has it: the collection is read as it was before.
  expect((await run(file, { envName: 'qa', envVars: { a: 'file' } })).error).toBeUndefined();
  await expect(run(file, { ...options, envName: 'default' })).rejects.toThrow('always apply');
});

it('works for a folder', async () => {
  const folder = join(dir, 'folder');
  await mkdir(folder);
  await writeFile(
    join(folder, 'opencollection.yml'),
    `opencollection: "1.0.0"\ninfo: { name: F }\nconfig:\n  environments:${ENVIRONMENTS}\n`
  );
  await writeFile(
    join(folder, 'r.yaml'),
    `info: { name: R, type: http }\nhttp: { method: GET, url: "${base}/{{a}}" }\n`
  );
  expect((await run(folder, { envName: 'staging' })).url).toBe('/staging');
});
