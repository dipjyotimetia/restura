// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BackupError,
  type BackupRow,
  buildBackupV2,
  isEncryptedBackup,
  MIN_PBKDF2_ITERATIONS,
  openBackup,
  previewBackup,
  serializeBackup,
} from '../backup';

const row = (id: string, state: unknown, version: number): BackupRow => ({
  id,
  name: id,
  updatedAt: 1,
  encryptedData: JSON.stringify({ state, version }),
});

const stores = (): Record<string, BackupRow[]> => ({
  collections: [
    row('collection-storage', { collections: [{ id: 'a' }, { id: 'b' }], other: 'x' }, 3),
  ],
  cookies: [row('restura-cookies', { cookies: [{ id: 'c' }] }, 2)],
  history: [],
});

const build = () => buildBackupV2(stores(), { appVersion: '9.9.9', now: new Date('2026-01-02') });

async function expectBackupError(p: Promise<unknown>, code: string): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(BackupError);
  expect((err as BackupError).code).toBe(code);
}

describe('backup v2 manifest', () => {
  it('records sha256, item count and persisted version per store', async () => {
    const doc = await build();
    expect(doc.format).toBe('restura-backup');
    expect(doc.version).toBe(2);
    expect(doc.appVersion).toBe('9.9.9');
    expect(doc.createdAt).toBe('2026-01-02T00:00:00.000Z');
    expect(doc.manifest.collections).toMatchObject({ count: 2, persistVersion: 3 });
    expect(doc.manifest.cookies).toMatchObject({ count: 1, persistVersion: 2 });
    expect(doc.manifest.history).toMatchObject({ count: 0, persistVersion: null });
    expect(doc.manifest.collections?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('plaintext round trip', () => {
  it('reads back exactly what was written and marks it verified', async () => {
    const text = await serializeBackup(await build());
    expect(isEncryptedBackup(text)).toBe(false);
    const opened = await openBackup(text);
    expect(opened).toMatchObject({ source: 'v2', verified: true, appVersion: '9.9.9' });
    expect(opened.stores).toEqual(stores());
  });
});

describe('encrypted round trip', () => {
  it('encrypts the whole file and decrypts with the passphrase', async () => {
    const text = await serializeBackup(await build(), 'correct horse battery');
    const envelope = JSON.parse(text);
    expect(envelope).toMatchObject({
      format: 'restura-backup-encrypted',
      kdf: 'PBKDF2-SHA256',
      iterations: MIN_PBKDF2_ITERATIONS,
    });
    expect(text).not.toContain('collection-storage');
    expect(isEncryptedBackup(text)).toBe(true);

    const opened = await openBackup(text, 'correct horse battery');
    expect(opened).toMatchObject({ source: 'v2-encrypted', verified: true });
    expect(opened.stores).toEqual(stores());
  });

  it('asks for a passphrase when none is given', async () => {
    const text = await serializeBackup(await build(), 'pw-12345678');
    await expectBackupError(openBackup(text), 'passphrase-required');
  });

  it('rejects a wrong passphrase', async () => {
    const text = await serializeBackup(await build(), 'pw-12345678');
    await expectBackupError(openBackup(text, 'pw-87654321'), 'decrypt-failed');
  });

  it('rejects a flipped ciphertext byte', async () => {
    const envelope = JSON.parse(await serializeBackup(await build(), 'pw-12345678'));
    const bytes = Buffer.from(envelope.ciphertext, 'base64');
    bytes[10] = (bytes[10] ?? 0) ^ 0xff;
    envelope.ciphertext = bytes.toString('base64');
    await expectBackupError(openBackup(JSON.stringify(envelope), 'pw-12345678'), 'decrypt-failed');
  });

  it('rejects a truncated ciphertext', async () => {
    const envelope = JSON.parse(await serializeBackup(await build(), 'pw-12345678'));
    envelope.ciphertext = envelope.ciphertext.slice(0, envelope.ciphertext.length / 2);
    await expectBackupError(openBackup(JSON.stringify(envelope), 'pw-12345678'), 'decrypt-failed');
  });

  it('refuses a downgraded or absurd iteration count before deriving a key', async () => {
    const envelope = JSON.parse(await serializeBackup(await build(), 'pw-12345678'));
    await expectBackupError(
      openBackup(JSON.stringify({ ...envelope, iterations: 1000 }), 'pw-12345678'),
      'unsupported-kdf'
    );
    await expectBackupError(
      openBackup(JSON.stringify({ ...envelope, iterations: 2_000_000_000 }), 'pw-12345678'),
      'unsupported-kdf'
    );
  });
});

describe('tampered and truncated plaintext files', () => {
  it('rejects edited rows whose hash no longer matches', async () => {
    const doc = JSON.parse(await serializeBackup(await build()));
    doc.stores.cookies[0].encryptedData = JSON.stringify({
      state: { cookies: [{ id: 'evil' }] },
      version: 2,
    });
    await expectBackupError(openBackup(JSON.stringify(doc)), 'tampered');
  });

  it('rejects a doctored hash', async () => {
    const doc = JSON.parse(await serializeBackup(await build()));
    doc.manifest.collections.sha256 = '0'.repeat(64);
    await expectBackupError(openBackup(JSON.stringify(doc)), 'tampered');
  });

  it('rejects a store smuggled in without a manifest entry', async () => {
    const doc = JSON.parse(await serializeBackup(await build()));
    doc.stores.settings = [row('app-settings-storage', { x: 1 }, 4)];
    await expectBackupError(openBackup(JSON.stringify(doc)), 'tampered');
  });

  it('rejects a manifest entry whose store was removed', async () => {
    const doc = JSON.parse(await serializeBackup(await build()));
    delete doc.stores.cookies;
    await expectBackupError(openBackup(JSON.stringify(doc)), 'tampered');
  });

  it('rejects a truncated file as not JSON', async () => {
    const text = await serializeBackup(await build());
    await expectBackupError(openBackup(text.slice(0, text.length - 40)), 'not-json');
    const enc = await serializeBackup(await build(), 'pw-12345678');
    await expectBackupError(openBackup(enc.slice(0, enc.length - 40), 'pw-12345678'), 'not-json');
  });

  it('rejects files that are not backups', async () => {
    await expectBackupError(openBackup('{"version":7}'), 'not-a-backup');
    await expectBackupError(openBackup('[]'), 'not-a-backup');
  });

  it('rejects a backup format newer than this app', async () => {
    const doc = JSON.parse(await serializeBackup(await build()));
    await expectBackupError(openBackup(JSON.stringify({ ...doc, version: 3 })), 'not-a-backup');
  });
});

describe('v1 backups', () => {
  const v1 = JSON.stringify({
    version: 7,
    format: 'plaintext',
    exportedAt: 1,
    data: { collections: stores().collections, cookies: stores().cookies },
  });

  it('still opens, flagged as unverified', async () => {
    const opened = await openBackup(v1);
    expect(opened).toMatchObject({ source: 'v1', verified: false });
    expect(Object.keys(opened.stores).sort()).toEqual(['collections', 'cookies']);
  });
});

describe('restore preview', () => {
  it('counts global variables', async () => {
    const doc = await buildBackupV2(
      {
        globals: [
          row('globals-storage', { vars: { a: '1', b: '2' } }, 1),
          row('globals-storage__undecryptable', { vars: { old: '1' } }, 1),
          { ...row('cut-off', {}, 1), encryptedData: '{' },
        ],
      },
      { appVersion: '9.9.9' }
    );
    const opened = await openBackup(await serializeBackup(doc));
    expect(previewBackup(opened, {}).stores).toMatchObject([{ store: 'globals', items: 2 }]);
  });

  const current = {
    collections: { persistName: 'collection-storage', version: 4 },
    cookies: { persistName: 'restura-cookies', version: 2 },
  } as const;

  it('reports counts, versions and whether a migration will run', async () => {
    const opened = await openBackup(await serializeBackup(await build()));
    const preview = previewBackup(opened, current);
    expect(preview.verified).toBe(true);
    expect(preview.blocker).toBeNull();
    expect(preview.stores).toEqual([
      {
        store: 'collections',
        items: 2,
        persistVersion: 3,
        currentVersion: 4,
        migration: 'will-run',
      },
      { store: 'cookies', items: 1, persistVersion: 2, currentVersion: 2, migration: 'none' },
    ]);
  });

  it('blocks a backup written by a newer schema and marks unknown stores', async () => {
    const opened = await openBackup(await serializeBackup(await build()));
    const preview = previewBackup(opened, {
      collections: { persistName: 'collection-storage', version: 2 },
    });
    expect(preview.blocker).toMatch(/newer Restura/);
    expect(preview.stores.find((s) => s.store === 'cookies')?.migration).toBe('unknown');
  });
});
