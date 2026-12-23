import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '../../types';
import { internalToOC } from '../from-internal';
import { saveCollectionToDir, saveCollectionToFile } from './fs-writer';

const MANIFEST = '.restura-managed-files.json';

const request = (id: string, name: string, url = `https://api.test/${id}`): CollectionItem =>
  ({
    id,
    name,
    type: 'request',
    request: {
      id,
      name,
      type: 'http',
      method: 'GET',
      url,
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
  }) as unknown as CollectionItem;

const folder = (id: string, name: string, items: CollectionItem[]): CollectionItem =>
  ({ id, name, type: 'folder', items }) as unknown as CollectionItem;

const oc = (items: CollectionItem[]) =>
  internalToOC({ id: 'c', name: 'Team', items } as unknown as Collection);

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'restura-fs-writer-'));
  dir = join(root, 'col');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function tree(base = dir): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string, prefix: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(current, entry.name), rel);
      else out.push(rel);
    }
  };
  await walk(base, '');
  return out.sort();
}

describe('saveCollectionToDir', () => {
  it('writes the layout plus an ownership manifest and leaves no temp dirs', async () => {
    const result = await saveCollectionToDir(
      oc([request('r1', 'Ping'), folder('f', 'Users', [request('r2', 'List')])]),
      dir
    );
    expect(result.removedFiles).toEqual([]);
    expect(result.managedFiles).toContain('opencollection.yml');
    expect(Object.keys(result.fingerprints).sort()).toEqual([...result.managedFiles].sort());
    const files = await tree();
    expect(files).toContain(MANIFEST);
    expect(files.filter((f) => f !== MANIFEST)).toEqual([...result.managedFiles].sort());
    expect(JSON.parse(await readFile(join(dir, MANIFEST), 'utf8'))).toEqual({
      version: 1,
      files: result.managedFiles,
    });
    expect((await readdir(root)).filter((n) => n.startsWith('.restura-'))).toEqual([]);
  });

  it('removes stale managed files and prunes their empty folders, but keeps unrelated files', async () => {
    const first = await saveCollectionToDir(
      oc([request('r1', 'Ping'), folder('f', 'Users', [request('r2', 'List')])]),
      dir
    );
    await writeFile(join(dir, 'README.md'), 'mine');
    const second = await saveCollectionToDir(oc([request('r1', 'Ping')]), dir);
    expect(second.removedFiles.sort()).toEqual(
      first.managedFiles.filter((f) => !second.managedFiles.includes(f)).sort()
    );
    const files = await tree();
    expect(files).toContain('README.md');
    expect(files.some((f) => f.startsWith('users/') || f.startsWith('Users/'))).toBe(false);
  });

  it('saves items whose names are longer than a file name may be, without collisions', async () => {
    const long = 'Very long name '.repeat(30);
    const { managedFiles } = await saveCollectionToDir(
      oc([request('r1', long), request('r2', long), folder('f', long, [request('r3', long)])]),
      dir
    );
    // The root file, two requests, the folder's metadata and its request.
    expect(new Set(managedFiles).size).toBe(5);
    expect((await tree()).filter((f) => f !== MANIFEST)).toEqual([...managedFiles].sort());
  });

  it('tolerates a stale file that was already deleted', async () => {
    const first = await saveCollectionToDir(
      oc([request('r1', 'Ping'), request('r2', 'Gone')]),
      dir
    );
    const gone = first.managedFiles.find((f) => f !== 'opencollection.yml' && f.includes('gone'));
    expect(gone).toBeDefined();
    await unlink(join(dir, gone as string));
    const second = await saveCollectionToDir(oc([request('r1', 'Ping')]), dir);
    expect(second.removedFiles).toContain(gone);
  });

  it('ignores a malformed manifest (owns nothing) and refuses to overwrite unowned files', async () => {
    const first = await saveCollectionToDir(oc([request('r1', 'Ping')]), dir);
    await writeFile(join(dir, MANIFEST), JSON.stringify({ version: 2, files: first.managedFiles }));
    await expect(saveCollectionToDir(oc([request('r1', 'Ping')]), dir)).rejects.toThrow(
      'Refusing to overwrite unowned file'
    );
    await writeFile(join(dir, MANIFEST), '{not json');
    await expect(saveCollectionToDir(oc([request('r1', 'Ping')]), dir)).rejects.toThrow(
      'Refusing to overwrite unowned file'
    );
  });

  it('trusts the caller ownership list over the manifest', async () => {
    const first = await saveCollectionToDir(oc([request('r1', 'Ping')]), dir);
    await rm(join(dir, MANIFEST));
    const second = await saveCollectionToDir(oc([request('r1', 'Ping')]), dir, {
      previousManagedFiles: [...first.managedFiles, '../escape.yml', 'notes.txt'],
    });
    expect(second.managedFiles).toEqual(first.managedFiles);
  });

  it('refuses when a managed file changed since it was loaded', async () => {
    const first = await saveCollectionToDir(oc([request('r1', 'Ping')]), dir);
    const expectedPreviousFingerprints = { ...first.fingerprints };
    await writeFile(join(dir, 'opencollection.yml'), 'edited elsewhere\n');
    await expect(
      saveCollectionToDir(oc([request('r1', 'Pong')]), dir, { expectedPreviousFingerprints })
    ).rejects.toThrow('Managed collection file changed since it was loaded: opencollection.yml');
  });

  it('refuses when the manifest changed since it was loaded', async () => {
    await saveCollectionToDir(oc([request('r1', 'Ping')]), dir);
    await expect(
      saveCollectionToDir(oc([request('r1', 'Ping')]), dir, {
        expectedManifestFingerprint: sha('something else'),
      })
    ).rejects.toThrow(`Managed collection file changed since it was loaded: ${MANIFEST}`);
    await expect(
      saveCollectionToDir(oc([request('r1', 'Ping')]), dir, { expectedManifestFingerprint: null })
    ).rejects.toThrow('changed since it was loaded');
  });

  it('accepts matching fingerprints, including a deleted file recorded as null', async () => {
    const first = await saveCollectionToDir(oc([request('r1', 'Ping'), request('r2', 'Old')]), dir);
    const manifest = sha(await readFile(join(dir, MANIFEST), 'utf8'));
    const stale = first.managedFiles.find((f) => f.includes('old')) as string;
    await unlink(join(dir, stale));
    const second = await saveCollectionToDir(oc([request('r1', 'Ping')]), dir, {
      expectedPreviousFingerprints: { ...first.fingerprints, [stale]: null },
      expectedManifestFingerprint: manifest,
    });
    expect(second.removedFiles).toEqual([stale]);
  });

  it('rolls back every mutation when a later step fails', async () => {
    const first = await saveCollectionToDir(oc([request('r1', 'Ping'), request('r2', 'Old')]), dir);
    const before = Object.fromEntries(
      await Promise.all(
        first.managedFiles.map(async (f) => [f, await readFile(join(dir, f), 'utf8')] as const)
      )
    );
    let calls = 0;
    await expect(
      saveCollectionToDir(oc([request('r1', 'Ping', 'https://api.test/changed')]), dir, {
        beforeMutation: async () => {
          calls++;
          if (calls === 3) throw new Error('disk full');
        },
      })
    ).rejects.toThrow('disk full');
    for (const [file, content] of Object.entries(before)) {
      expect(await readFile(join(dir, file), 'utf8')).toBe(content);
    }
  });

  it('never rolls back over a file someone else changed meanwhile', async () => {
    const first = await saveCollectionToDir(oc([request('r1', 'Ping')]), dir);
    const target = first.managedFiles.find((f) => f !== 'opencollection.yml') as string;
    let step = 0;
    await expect(
      saveCollectionToDir(oc([request('r1', 'Ping', 'https://api.test/v2')]), dir, {
        beforeMutation: async (file) => {
          step++;
          if (step === 2) {
            // The first written file is changed externally, then the save fails.
            await writeFile(join(dir, target), 'external edit\n');
            throw new Error(`stop at ${file}`);
          }
        },
      })
    ).rejects.toThrow('stop at');
    expect(await readFile(join(dir, target), 'utf8')).toBe('external edit\n');
  });

  it('refuses a destination that is a symbolic link', async () => {
    const real = join(root, 'real');
    await mkdir(real);
    await symlink(real, dir);
    await expect(saveCollectionToDir(oc([request('r1', 'Ping')]), dir)).rejects.toThrow(
      'symbolic link'
    );
  });

  it('refuses a destination outside the trusted root and accepts one inside', async () => {
    const trusted = join(root, 'trusted');
    await mkdir(trusted);
    const outside = join(root, 'elsewhere');
    await mkdir(outside);
    const link = join(trusted, 'link');
    await symlink(outside, link);
    await expect(
      saveCollectionToDir(oc([request('r1', 'Ping')]), join(link, 'col'), { trustedRoot: trusted })
    ).rejects.toThrow('symbolic link');
    await expect(
      saveCollectionToDir(oc([request('r1', 'Ping')]), join(trusted, 'new', 'col'), {
        trustedRoot: trusted,
      })
    ).resolves.toMatchObject({ removedFiles: [] });
  });

  it('refuses to write through a symlinked subfolder inside the destination', async () => {
    await saveCollectionToDir(oc([request('r1', 'Ping')]), dir);
    const outside = join(root, 'outside');
    await mkdir(outside);
    await symlink(outside, join(dir, 'users'));
    await expect(
      saveCollectionToDir(
        oc([request('r1', 'Ping'), folder('f', 'users', [request('r2', 'List')])]),
        dir
      )
    ).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
  });
});

describe('saveCollectionToFile', () => {
  it('writes the bundled YAML', async () => {
    const file = join(root, 'bundle.yml');
    await saveCollectionToFile(oc([request('r1', 'Ping')]), file);
    expect(await readFile(file, 'utf8')).toContain('https://api.test/r1');
  });
});
