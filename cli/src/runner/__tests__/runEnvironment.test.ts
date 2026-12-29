import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadHttpEnvironmentFiles, loadRunEnvironment } from '../runEnvironment';

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'restura-env-'));
  file = join(dir, 'http-client.env.json');
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  vi.stubEnv('SECRET', 'leak');
  await writeFile(file, '{"$shared":{"v":"1"},"dev":{"host":"${SECRET}"},"prod":{"host":"p"}}');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it('reads the chosen environment, and nothing from the machine', async () => {
  expect(await loadRunEnvironment(file, 'dev')).toMatchObject({
    variables: { v: '1', host: '${SECRET}' },
    secrets: [],
  });
  await writeFile(join(dir, 'http-client.private.env.json'), '{"dev":{"key":"k3y"}}');
  expect(await loadRunEnvironment(file, 'dev')).toMatchObject({
    variables: { key: 'k3y' },
    secrets: ['k3y'],
  });
  expect(process.stderr.write).toHaveBeenCalledWith(
    expect.stringContaining('http-client.private.env.json')
  );
});

it('lists the names when none or an unknown one is given', async () => {
  await expect(loadRunEnvironment(file, undefined)).rejects.toThrow(/--env-name \(dev, prod\)/);
  // The collection can still have it, so this is not an error yet.
  expect(await loadRunEnvironment(file, 'qa')).toMatchObject({
    variables: {},
    nameProblem: expect.stringMatching(/"qa" \(dev, prod\)/),
  });
});

it('keeps flat files as they were, without --env-name', async () => {
  const flat = join(dir, 'env.json');
  await writeFile(flat, '{"host":"${SECRET}"}');
  expect((await loadRunEnvironment(flat, undefined)).variables).toEqual({ host: 'leak' });
  const nameProblem = expect.stringContaining('--env-name needs');
  expect(await loadRunEnvironment(flat, 'dev')).toMatchObject({
    variables: { host: 'leak' },
    nameProblem,
  });
  expect(await loadRunEnvironment(undefined, 'dev')).toMatchObject({ variables: {}, nameProblem });
});

it('says which private file is broken, without its text', async () => {
  await writeFile(join(dir, 'http-client.private.env.json'), '{"dev": s3cret');
  await expect(loadRunEnvironment(file, 'dev')).rejects.toThrow(
    /^http-client.private.env.json: is not valid JSON$/
  );
});

it.each(['{"host":"${SECRET}"}', '{"name":"x","values":[{"key":"host","value":"${SECRET}"}]}'])(
  'never reads http-client.env.json as %s, which could take any variable',
  async (text) => {
    await writeFile(file, text);
    await expect(loadRunEnvironment(file, undefined)).rejects.toThrow(
      'expected named environments'
    );
  }
);

it('does not follow a link out of the folder, except in the file the user named', async () => {
  const project = join(dir, 'project');
  await mkdir(project);
  await writeFile(join(dir, 'auth.json'), '{"dev":{"token":"t"}}');
  await symlink(join(dir, 'auth.json'), join(project, 'http-client.env.json'));
  const linked = join(project, 'http-client.env.json');
  expect((await loadRunEnvironment(linked, 'dev')).variables).toEqual({ token: 't' });
  await expect(loadHttpEnvironmentFiles(linked, project)).rejects.toThrow(
    /^http-client.env.json is outside/
  );
  await symlink(join(dir, 'auth.json'), join(project, 'http-client.private.env.json'));
  await expect(loadRunEnvironment(linked, 'dev')).rejects.toThrow(
    /^http-client.private.env.json is outside/
  );
});
