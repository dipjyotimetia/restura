import { describe, expect, it } from 'vitest';
import { base64UrlEncode, MIN_PBKDF2_ITERATIONS } from './crypto';
import {
  assertKdfParamsSafe,
  blobAddress,
  deriveSyncKeys,
  newKdfParams,
  sameKdf,
} from './engine-crypto';
import {
  isSafeLayoutPath,
  layoutFilesToCollection,
  layoutFilesToOpenCollection,
} from './engine-layout';

const ROOT = 'opencollection: 1.0.0\ninfo:\n  name: Synced\n';
const req = (name: string, seq?: number) =>
  `info:\n  name: ${name}\n  type: http\n${seq === undefined ? '' : `  seq: ${seq}\n`}http:\n  method: GET\n  url: https://api.test/${name}\n`;

const names = (items: unknown[] | undefined): string[] =>
  (items ?? []).map((i) => (i as { info: { name: string } }).info.name);

describe('isSafeLayoutPath', () => {
  it.each([
    ['a/b.yml', true],
    ['', false],
    ['x'.repeat(1025), false],
    ['a\\b.yml', false],
    ['a\0b', false],
    ['/abs.yml', false],
    ['a//b.yml', false],
    ['./a.yml', false],
    ['a/../b.yml', false],
  ])('%j → %s', (path, safe) => {
    expect(isSafeLayoutPath(path)).toBe(safe);
  });

  it('rejects non-strings', () => {
    expect(isSafeLayoutPath(7 as unknown as string)).toBe(false);
  });
});

describe('layoutFilesToOpenCollection', () => {
  it('requires the root file', () => {
    expect(() => layoutFilesToOpenCollection({ 'a.yml': req('a') })).toThrow(
      'has no opencollection.yml'
    );
  });

  it('refuses unsafe paths', () => {
    expect(() =>
      layoutFilesToOpenCollection({ 'opencollection.yml': ROOT, '../x.yml': req('x') })
    ).toThrow('unsafe path');
  });

  it('orders by seq then file name, skips non-YAML and scalar documents', () => {
    const oc = layoutFilesToOpenCollection({
      'opencollection.yml': ROOT,
      'b.yml': req('b'),
      'a.yaml': req('a'),
      'first.yml': req('first', 1),
      'notes.txt': 'ignored',
      'scalar.yml': 'just a string',
    });
    expect(oc.bundled).toBe(false);
    expect(names(oc.items)).toEqual(['first', 'a', 'b']);
  });

  it('builds folders from _folder.yaml, names bare folders after the directory and drops empty ones', () => {
    const oc = layoutFilesToOpenCollection({
      'opencollection.yml': ROOT,
      'Users/_folder.yaml': 'info:\n  name: User APIs\n  type: folder\n  seq: 1\n',
      'Users/list.yml': req('list'),
      'Bare/get.yml': req('get'),
      'Empty/notes.txt': 'nothing',
      'Scalar/_folder.yaml': '42',
      'Scalar/inner.yml': req('inner'),
    });
    expect(names(oc.items)).toEqual(['User APIs', 'Bare', 'Scalar']);
    const users = oc.items?.[0] as { items: unknown[] };
    expect(names(users.items)).toEqual(['list']);
  });

  it('treats a root-level _folder.yaml as an ordinary document', () => {
    const oc = layoutFilesToOpenCollection({
      'opencollection.yml': ROOT,
      '_folder.yaml': req('rootish'),
    });
    expect(names(oc.items)).toEqual(['rootish']);
  });

  it('layoutFilesToCollection keeps the local collection id', () => {
    const collection = layoutFilesToCollection(
      { 'opencollection.yml': ROOT, 'a.yml': req('a') },
      'local-id'
    );
    expect(collection.id).toBe('local-id');
    expect(collection.name).toBe('Synced');
    expect(collection.items).toHaveLength(1);
  });
});

describe('assertKdfParamsSafe', () => {
  const salt16 = base64UrlEncode(new Uint8Array(16));

  it.each([
    ['null', null, 'missing'],
    ['a string', 'x', 'missing'],
    ['no iterations', { salt: salt16 }, 'iterations is not a number'],
    ['numeric salt', { iterations: MIN_PBKDF2_ITERATIONS, salt: 5 }, 'salt is not a string'],
    [
      'non-base64url salt',
      { iterations: MIN_PBKDF2_ITERATIONS, salt: '***' },
      'salt is not base64url',
    ],
    [
      'oversized salt',
      { iterations: MIN_PBKDF2_ITERATIONS, salt: base64UrlEncode(new Uint8Array(65)) },
      'longer than 64 bytes',
    ],
    ['weak iterations', { iterations: 1000, salt: salt16 }, "Refusing the bucket's key settings"],
  ])('refuses %s', (_label, raw, message) => {
    expect(() => assertKdfParamsSafe(raw)).toThrow(message);
  });

  it('accepts fresh params and compares them', () => {
    const params = newKdfParams();
    expect(assertKdfParamsSafe(params)).toEqual(params);
    expect(sameKdf(params, { ...params })).toBe(true);
    expect(sameKdf(params, { ...params, salt: salt16 })).toBe(false);
  });

  it('needs a passphrase to derive keys', async () => {
    await expect(deriveSyncKeys('', newKdfParams())).rejects.toThrow('A passphrase is required.');
  });

  it('addresses plaintext blobs by SHA-256 hex without keys', async () => {
    expect(await blobAddress(undefined, new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });
});
