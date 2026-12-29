import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dotenvValue, httpFileFolder, readHttpFileBody, readMachineValue } from '../httpFileDisk';

let base: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'restura-disk-'));
  await mkdir(join(base, 'work/api'), { recursive: true });
  await writeFile(join(base, 'secret'), 's');
  await writeFile(join(base, 'work/api/a.http'), '');
});
afterEach(() => rm(base, { recursive: true, force: true }));

const read = async (path: string, workspace = 'work') =>
  Buffer.from(
    await readHttpFileBody(
      path,
      await httpFileFolder(join(base, 'work/api/a.http'), join(base, workspace))
    )
  ).toString();

describe('files a body may name', () => {
  it('come from beside the file, else from the workspace', async () => {
    await writeFile(join(base, 'work/api/one'), '1');
    await writeFile(join(base, 'work/two'), '2');
    expect(await read('./one')).toBe('1');
    expect(await read('two')).toBe('2');
    expect(await read('../two')).toBe('2');
    expect(await read(join(base, 'work/two'))).toBe('2');
    await writeFile(join(base, 'work/one'), 'other');
    await expect(read('./one')).rejects.toThrow('two different files');
    await writeFile(join(base, 'work/one'), '1');
    expect(await read('./one')).toBe('1');
  });

  it('stay inside the workspace, links followed', async () => {
    await symlink(join(base, 'secret'), join(base, 'work/api/link'));
    for (const path of ['../../secret', join(base, 'secret'), './link', '/etc/passwd', '..']) {
      await expect(read(path)).rejects.toThrow(/outside|not a file/);
    }
    // Started from somewhere else: only the file's own folder.
    await writeFile(join(base, 'work/two'), '2');
    await mkdir(join(base, 'elsewhere'));
    await expect(read('../two', 'elsewhere')).rejects.toThrow('outside');
  });

  it('stay inside the repository of the file, and out of the home folder', async () => {
    await writeFile(join(base, 'work/two'), '2');
    vi.stubEnv('HOME', join(base, 'work'));
    await expect(read('../two')).rejects.toThrow('outside');
    vi.unstubAllEnvs();
    expect(await read('../two')).toBe('2');
    await mkdir(join(base, 'work/api/.git'));
    await expect(read('../two')).rejects.toThrow('outside');
  });

  it('are not hidden ones of the home folder', async () => {
    await mkdir(join(base, 'work/api/.config/gh'), { recursive: true });
    await writeFile(join(base, 'work/api/.config/gh/hosts.yml'), 'token');
    await writeFile(join(base, 'work/api/body'), 'b');
    expect(await read('.config/gh/hosts.yml')).toBe('token');
    vi.stubEnv('HOME', join(base, 'work/api'));
    await expect(read('.config/gh/hosts.yml', 'work/api')).rejects.toThrow('can hold credentials');
    expect(await read('body', 'work/api')).toBe('b');
    vi.stubEnv('HOME', join(base, 'missing'));
    expect(await read('body')).toBe('b');
    vi.unstubAllEnvs();
  });

  it('hold no credentials and are not too large', async () => {
    await mkdir(join(base, 'work/.git'));
    await writeFile(join(base, 'work/.git/config'), 'token');
    await writeFile(join(base, 'work/.env'), 'A=1');
    await symlink(join(base, 'work/.env'), join(base, 'work/api/link'));
    for (const path of ['../.git/config', '../.env', './link']) {
      await expect(read(path)).rejects.toThrow('can hold credentials');
    }
    await mkdir(join(base, 'work/.ssh'));
    for (const name of ['.envrc', 'prod.env', '.git-credentials', 'id_rsa', 'a.PEM', '.ssh/x']) {
      await writeFile(join(base, 'work', name), 'k');
      await expect(read(`../${name}`)).rejects.toThrow('can hold credentials');
    }
    // Only the folders inside the project count.
    await mkdir(join(base, 'gcloud/a'), { recursive: true });
    await writeFile(join(base, 'gcloud/a/body'), 'b');
    const below = await httpFileFolder(join(base, 'gcloud/a/x.http'), join(base, 'gcloud/a'));
    expect(Buffer.from(await readHttpFileBody('body', below)).toString()).toBe('b');
    await writeFile(join(base, 'work/big'), '');
    await truncate(join(base, 'work/big'), 20 * 1024 * 1024 + 1);
    await expect(read('big')).rejects.toThrow('larger than 20 MB');
    await expect(read('none')).rejects.toThrow('no such file');
    await expect(read('.')).rejects.toThrow('is not a file');
  });
});

it.each([
  ['A=1', '1'],
  ['A = 1 # one', '1'],
  ['A=a#b', 'a#b'],
  ["A='x # y'", 'x # y'],
  ['A="l1\\nl2"', 'l1\nl2'],
  ['A=', ''],
  ['A= # none', ''],
  ['A=1\nA=2', '2'],
  ['#A=1', undefined],
  ['AB=1', undefined],
])('reads A from %j', (text, expected) => {
  expect(dotenvValue(text, 'A')).toBe(expected);
});

it('reads .env, but not through a link that leaves the folder', async () => {
  const folder = await httpFileFolder(join(base, 'work/api/a.http'), join(base, 'work'));
  const token = { source: 'dotenv', name: 'TOKEN' } as const;
  expect(readMachineValue(token, folder)).toEqual({ refusal: 'TOKEN is not set in .env' });
  await writeFile(join(base, 'secret'), 'TOKEN=t');
  await symlink(join(base, 'secret'), join(base, 'work/api/.env'));
  expect(readMachineValue(token, folder)).toEqual({ refusal: expect.stringMatching(/outside/) });
  await rm(join(base, 'work/api/.env'));
  await writeFile(join(base, 'work/api/.env'), 'TOKEN=t');
  expect(readMachineValue(token, folder)).toEqual({ value: 't' });
});
