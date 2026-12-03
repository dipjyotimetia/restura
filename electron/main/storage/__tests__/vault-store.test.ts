// @vitest-environment node
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }));

import { createResilientStore } from '../resilient-store';
import { __setVaultStoreForTests, vaultGet, vaultSet, vaultUnset } from '../vault-handler';

const KEY = 'c'.repeat(64);
let dir: string;
const open = () => createResilientStore({ name: 'v', cwd: dir, encryptionKey: KEY });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-store-'));
});
afterEach(() => {
  __setVaultStoreForTests(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('vault key collisions (dot-notation)', () => {
  it("setting 'a' does not clobber 'a.b'", () => {
    __setVaultStoreForTests(open() as never);
    vaultSet('a.b', 'dotted');
    vaultSet('a', 'plain');
    expect(vaultGet('a.b')).toEqual({ value: 'dotted' });
    expect(vaultGet('a')).toEqual({ value: 'plain' });
    vaultUnset('a');
    expect(vaultGet('a.b')).toEqual({ value: 'dotted' });
    expect(vaultGet('a')).toEqual({ value: null });
  });

  it('treats __proto__ as a plain name', () => {
    __setVaultStoreForTests(open() as never);
    vaultSet('__proto__', 'p');
    expect(vaultGet('__proto__')).toEqual({ value: 'p' });
  });

  it('migrates legacy nested data without loss', () => {
    const legacy = open();
    const rec = (value: string) => ({ value, updatedAt: 1 });
    legacy.set('TOKEN', rec('t'));
    legacy.set('my.api.key', rec('nested'));
    __setVaultStoreForTests(open() as never);
    expect(vaultGet('TOKEN')).toEqual({ value: 't' });
    expect(vaultGet('my.api.key')).toEqual({ value: 'nested' });
    expect(Object.keys(open().store)).toEqual(['vaultEntries']);
    // idempotent on a reopened, already-flat store
    __setVaultStoreForTests(open() as never);
    expect(vaultGet('my.api.key')).toEqual({ value: 'nested' });
  });
});
