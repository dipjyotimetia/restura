import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadCollectionDirectory,
  loadCollectionFromDir,
  loadCollectionFromFile,
} from '@shared/opencollection/node/fs-reader';
import { describe, expect, it } from 'vitest';

const FIXTURES = 'tests/fixtures/opencollection';

describe('fs-reader', () => {
  it('loads a bundled single-file collection', async () => {
    const oc = await loadCollectionFromFile(`${FIXTURES}/simple-http.yaml`);
    expect(oc.info.name).toBe('Simple HTTP Demo');
    expect(oc.items?.length).toBe(1);
  });

  it('loads a directory-layout collection with one folder and one request', async () => {
    const oc = await loadCollectionFromDir(`${FIXTURES}/dir-layout`);
    expect(oc.info.name).toBe('Dir Layout Demo');
    expect(oc.items?.length).toBe(1);
    const folder = oc.items?.[0] as { info: { name: string }; items: unknown[] };
    expect(folder.info.name).toBe('users');
    expect(folder.items.length).toBe(1);
  });

  it('throws on directory missing opencollection.yml', async () => {
    await expect(loadCollectionFromDir('/tmp/definitely-not-an-oc-dir-12345')).rejects.toThrow();
  });

  it('ignores unrelated YAML and does not claim it as managed content', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oc-reader-'));
    await writeFile(
      join(dir, 'opencollection.yml'),
      'opencollection: 1.0.0\ninfo:\n  name: Demo\n'
    );
    await writeFile(join(dir, 'workflow.yaml'), 'name: user workflow\nsteps: []\n');
    await writeFile(
      join(dir, 'request-looking.yaml'),
      'info: { type: http, name: Broken }\nhttp: {}\n'
    );
    await mkdir(join(dir, 'unrelated'));
    await writeFile(join(dir, 'unrelated', 'notes.yaml'), 'notes: keep me\n');

    const loaded = await loadCollectionDirectory(dir);

    expect(loaded.collection.items).toEqual([]);
    expect(loaded.managedFiles).toEqual(['opencollection.yml']);
  });

  it('refuses a symlinked collection root file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oc-reader-link-'));
    const outside = join(dir, '..', `${Date.now()}-outside.yaml`);
    await writeFile(outside, 'opencollection: 1.0.0\ninfo: { name: Outside }\n');
    await symlink(outside, join(dir, 'opencollection.yml'));

    await expect(loadCollectionFromDir(dir)).rejects.toThrow(/No opencollection/);
  });

  it('does not follow symlinked folder metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oc-reader-folder-link-'));
    await writeFile(
      join(dir, 'opencollection.yml'),
      'opencollection: 1.0.0\ninfo: { name: Safe }\n'
    );
    await mkdir(join(dir, 'linked-folder'));
    const outside = join(dir, '..', `${Date.now()}-folder.yaml`);
    await writeFile(outside, 'info: { name: Outside metadata }\n');
    await symlink(outside, join(dir, 'linked-folder', '_folder.yaml'));

    const loaded = await loadCollectionDirectory(dir);

    expect(loaded.collection.items).toEqual([]);
    expect(loaded.managedFiles).toEqual(['opencollection.yml']);
  });

  it('names the file, and the line, that is not valid YAML', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oc-reader-'));
    const root = 'opencollection: 1.0.0\ninfo:\n  name: Demo\n';
    await writeFile(join(dir, 'opencollection.yml'), root);
    await mkdir(join(dir, 'users'));
    await writeFile(join(dir, 'users', 'get.yml'), 'info:\n  name: "Get\n');
    await expect(loadCollectionDirectory(dir)).rejects.toThrow(
      /^users\/get\.yml is not valid YAML \(line \d+\): /
    );

    await writeFile(join(dir, 'opencollection.yml'), `${root}bad: [`);
    await expect(loadCollectionDirectory(dir)).rejects.toThrow(
      /^Could not read opencollection\.yml: Invalid YAML/
    );
  });

  it('says which file is not valid YAML when the parser gives no line', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oc-reader-'));
    await writeFile(
      join(dir, 'opencollection.yml'),
      'opencollection: 1.0.0\ninfo:\n  name: Demo\n'
    );
    await writeFile(join(dir, 'get.yaml'), 'a: 1\n---\nb: 2\n');
    await expect(loadCollectionFromDir(dir)).rejects.toThrow(
      /^get\.yaml is not valid YAML: expected a single document/
    );
  });

  it('names the folder without a root file, and a folder whose metadata is no use', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oc-reader-'));
    await expect(loadCollectionDirectory(dir)).rejects.toThrow(`opencollection.yaml in ${dir}`);
    await writeFile(
      join(dir, 'opencollection.yml'),
      'opencollection: 1.0.0\ninfo:\n  name: Demo\n'
    );
    await mkdir(join(dir, 'users', '_folder.yaml'), { recursive: true });
    await mkdir(join(dir, 'orders'));
    await writeFile(join(dir, 'orders', '_folder.yaml'), 'info: 5\n');
    for (const folder of ['users', 'orders']) {
      await writeFile(
        join(dir, folder, 'get.yaml'),
        'info:\n  name: Get\n  type: http\nhttp:\n  method: GET\n  url: https://a.test\n'
      );
    }
    const { collection, managedFiles } = await loadCollectionDirectory(dir);
    expect(collection.items).toMatchObject([
      { info: { name: 'orders' }, items: [{ info: { name: 'Get' } }] },
      { info: { name: 'users' }, items: [{ info: { name: 'Get' } }] },
    ]);
    expect(managedFiles).not.toContain('orders/_folder.yaml');
  });
});
