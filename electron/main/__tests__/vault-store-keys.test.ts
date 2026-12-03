import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createResilientStore } from '../storage/resilient-store';
import { __setVaultStoreForTests, vaultGet, vaultSet, vaultUnset } from '../storage/vault-handler';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-keys-'));
  __setVaultStoreForTests(createResilientStore({ name: 'v', cwd: dir }) as never);
});
afterEach(() => {
  __setVaultStoreForTests(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('vault keys that conf cannot parse as paths', () => {
  // Entries are stored flat by raw name, so these are ordinary keys now.
  for (const key of ['a[x', 'a[', 'a[0', '[x]']) {
    it(`round-trips ${JSON.stringify(key)} as a plain name`, () => {
      expect(vaultSet(key, 'v')).toEqual({ ok: true });
      expect(vaultGet(key)).toEqual({ value: 'v' });
      expect(vaultUnset(key)).toEqual({ ok: true });
      expect(vaultGet(key)).toEqual({ value: null });
    });
  }

  it('leaves keys conf accepts (a..b, a., a], .a) working as before', () => {
    for (const key of ['a..b', 'a.', 'a]', '.a']) {
      expect(vaultSet(key, 'v')).toEqual({ ok: true });
      expect(vaultGet(key)).toEqual({ value: 'v' });
      expect(vaultUnset(key)).toEqual({ ok: true });
    }
  });

  it('still round-trips existing dotted nested keys', () => {
    expect(vaultSet('a.b', 'v1')).toEqual({ ok: true });
    expect(vaultGet('a.b')).toEqual({ value: 'v1' });
    expect(vaultSet('my-team.api.token', 'v2')).toEqual({ ok: true });
    expect(vaultGet('my-team.api.token')).toEqual({ value: 'v2' });
    expect(vaultUnset('a.b')).toEqual({ ok: true });
    expect(vaultGet('a.b')).toEqual({ value: null });
  });
});
