// @vitest-environment node
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Permissions do not stop root, which CI may be: refuse by name instead.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const refuse =
    <A extends [unknown, ...unknown[]], R>(run: (...args: A) => Promise<R>) =>
    (...args: A) =>
      String(args[0]).includes('locked')
        ? Promise.reject(new Error(`EACCES: permission denied, open '${String(args[0])}'`))
        : run(...args);
  return { ...real, readFile: refuse(real.readFile), readdir: refuse(real.readdir) };
});

import { describeUnreadable, heldPaths, reservedPath } from '../unreadable-files';
import { loadCollectionDirectory, loadCollectionFromDir } from './fs-reader';

const ROOT = 'opencollection: 1.0.0\ninfo:\n  name: Demo\n';
const GET = 'info:\n  name: Get\n  type: http\nhttp:\n  method: GET\n  url: https://a.test\n';

describe('unreadable files in a collection folder', () => {
  let dir: string;
  const write = async (file: string, text: string) => {
    await fsp.mkdir(join(dir, file, '..'), { recursive: true });
    await fsp.writeFile(join(dir, file), text);
  };
  const report = async (knownFiles?: string[]) => {
    const loaded = await loadCollectionDirectory(dir, {
      keepGoing: true,
      ...(knownFiles && { knownFiles }),
    });
    return loaded.unreadableFiles.map(describeUnreadable);
  };

  beforeEach(async () => {
    dir = await fsp.mkdtemp(join(tmpdir(), 'oc-unreadable-'));
    await write('opencollection.yml', ROOT);
    await write('get.yaml', GET);
  });
  afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

  it('reports what is wrong with each file, and loads the others', async () => {
    await write('a-conflict.yaml', `${GET}<<<<<<< HEAD\n  a: 1\n=======\n`);
    await write('a-marker-only.yaml', '<<<<<<< HEAD\n');
    await write('b-syntax.yaml', 'info:\n  name: "Get\n');
    await write('c-empty.yaml', '\n');
    await write('d-field.yaml', GET.replace('  url: https://a.test\n', ''));
    await write('e-type.yaml', GET.replace('type: http', 'type: htp'));
    const bomb = [1, 2, 3, 4, 5, 6].map(
      (n) => `a${n}: &a${n} [${Array(10)
        .fill(n === 1 ? '[]' : `*a${n - 1}`)
        .join(', ')}]
`
    );
    await write(
      'f-big.yaml',
      `info: { type: http, name: Big }
${bomb.join('')}`
    );
    await write('g-locked.yaml', GET);
    await write('locked/get.yaml', GET);
    await write('m/_folder.yaml', '{}\n');
    await write('n/_folder.yaml/x.txt', '');
    await write('o-locked/_folder.yaml', 'info: { name: O }\n');
    await write('p-no-info.yaml', 'http: { url: https://a.test }\n');
    await write('proxy.yaml', 'http: { routers: {} }\n');
    await write('unrelated.yaml', 'info: { title: An API }\npaths: {}\n');
    const loaded = await loadCollectionDirectory(dir, { keepGoing: true });
    expect(loaded.collection.items).toMatchObject([{ info: { name: 'Get' } }]);
    expect(loaded.managedFiles).toEqual(['opencollection.yml', 'get.yaml']);
    expect(await report()).toEqual([
      'a-conflict.yaml is not valid YAML (line 7): it still has Git conflict markers (<<<<<<<)',
      'a-marker-only.yaml is not valid YAML (line 1): it still has Git conflict markers (<<<<<<<)',
      'b-syntax.yaml is not valid YAML (line 3): deficient indentation',
      'c-empty.yaml is not valid YAML: the file is empty',
      'd-field.yaml is not a valid request file: http.url: Invalid input',
      'e-type.yaml is not a valid request file: info.type: Invalid input: expected "http"',
      'f-big.yaml is not a valid request file: Document exceeds the maximum of 1000000 nodes',
      'Could not read g-locked.yaml: EACCES: permission denied',
      'Could not read locked: EACCES: permission denied',
      'm/_folder.yaml is not a valid folder file: info: Invalid input: expected object, received undefined',
      'Could not read n/_folder.yaml: it is not a regular file',
      'Could not read o-locked: EACCES: permission denied',
      'Could not read o-locked/_folder.yaml: EACCES: permission denied',
      'p-no-info.yaml is not a valid request file: info: Invalid input: expected object, received undefined',
    ]);
  });

  it('reports a known request whatever it has become', async () => {
    await write('get.yaml', 'hello: world\n');
    expect(await report()).toEqual([]);
    expect(await report(['get.yaml'])).toEqual([
      'get.yaml is not a valid request file: info.type: it is not a request',
    ]);
  });

  it('a strict load names every file, one per line', async () => {
    await write('a.yaml', 'x: [');
    await write('b.yaml', 'info: { type: http, name: B }\nhttp: {}\n');
    await expect(loadCollectionFromDir(dir)).rejects.toThrow(
      /^a\.yaml is not valid YAML \(line 1\): .*\nb\.yaml is not a valid request file: http\.url: .*$/
    );
  });

  it('stops at the first unreadable file unless told to go on, and always at the root', async () => {
    await write('locked.yaml', GET);
    await expect(loadCollectionDirectory(dir)).rejects.toThrow('Could not read locked.yaml');
    await write('opencollection.yml', 'info: 5\n');
    await expect(loadCollectionDirectory(dir, { keepGoing: true })).rejects.toThrow(
      /^Could not read opencollection\.yml: Invalid OpenCollection/
    );
    await write('opencollection.yml', '');
    await expect(loadCollectionDirectory(dir, { keepGoing: true })).rejects.toThrow(
      'Could not read opencollection.yml: Invalid YAML: the file is empty'
    );
    const locked = join(dir, 'locked-root');
    await fsp.mkdir(locked);
    await fsp.writeFile(join(locked, 'opencollection.yml'), ROOT);
    await expect(loadCollectionDirectory(locked)).rejects.toThrow(
      'Could not read opencollection.yml: EACCES: permission denied'
    );
  });

  it('knows which paths go with an unreadable one', () => {
    const isHeld = heldPaths(['a.yaml', 'users/_folder.yaml', 'closed']);
    expect(
      ['a.yaml', 'b.yaml', 'users/get.yaml', 'users-2/get.yaml', 'closed/x.yaml'].map(isHeld)
    ).toEqual([true, false, true, false, true]);
    expect(['a.yaml', 'users/_folder.yaml', 'closed'].map(reservedPath)).toEqual([
      'a.yaml',
      'users/_folder.yaml',
      'closed/_folder.yaml',
    ]);
  });
});
