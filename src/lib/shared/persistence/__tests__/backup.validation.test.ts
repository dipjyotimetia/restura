import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_FORMAT,
  BACKUP_KDF,
  BACKUP_VERSION,
  BackupError,
  buildBackupV2,
  describeRows,
  ENCRYPTED_BACKUP_FORMAT,
  MIN_PBKDF2_ITERATIONS,
  openBackup,
  serializeBackup,
} from '../backup';

const row = (id: string, state: unknown, version?: unknown) => ({
  id,
  encryptedData: JSON.stringify(version === undefined ? { state } : { state, version }),
});

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BackupError);
    return `${(error as BackupError).code}: ${(error as Error).message}`;
  }
  throw new Error('expected a BackupError');
}

const b64 = (n: number) => btoa('x'.repeat(n));
const envelope = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: ENCRYPTED_BACKUP_FORMAT,
    version: BACKUP_VERSION,
    kdf: BACKUP_KDF,
    iterations: MIN_PBKDF2_ITERATIONS,
    salt: b64(16),
    iv: b64(12),
    ciphertext: b64(32),
    ...overrides,
  });

type Doc = {
  manifest: Record<string, Record<string, unknown>>;
  stores: Record<string, unknown>;
};

describe('describeRows', () => {
  it('skips rows that are not parseable persisted blobs', () => {
    expect(
      describeRows([
        { id: 'a' },
        { id: 'b', encryptedData: 'not json' },
        { id: 'c', encryptedData: 'null' },
        { id: 'd', encryptedData: '7' },
        { id: 'e__undecryptable', encryptedData: JSON.stringify({ state: { x: [1] } }) },
      ])
    ).toEqual({ count: 0, persistVersion: null });
  });

  it('counts arrays and id-keyed entity maps, not scalars or empty or mixed maps', () => {
    expect(
      describeRows([
        row('s', {
          list: [1, 2],
          byId: { a: { n: 1 }, b: { n: 2 } },
          empty: {},
          mixed: { a: { n: 1 }, b: 2 },
          nested: [[]],
          flag: true,
          nothing: null,
        }),
        row('scalar', 'just a string'),
        row('nullstate', null),
      ])
    ).toEqual({ count: 5, persistVersion: null });
  });

  it('prefers the primary row version, otherwise the first versioned row', () => {
    const rows = [
      row('side', {}, 'x'),
      row('first', {}, 3),
      row('main', {}, 7),
      row('late', {}, 9),
    ];
    expect(describeRows(rows).persistVersion).toBe(3);
    expect(describeRows(rows, 'main').persistVersion).toBe(7);
    expect(describeRows([row('main', {}, 7), row('other', {}, 1)], 'main').persistVersion).toBe(7);
  });
});

describe('openBackup structure checks', () => {
  it('rejects a non-object document', async () => {
    expect(await codeOf(openBackup('[1,2]'))).toMatch(/^not-a-backup: .*no data section/);
    expect(await codeOf(openBackup('{oops'))).toMatch(/^not-json:/);
  });

  it('rejects a newer backup format version', async () => {
    expect(await codeOf(openBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 99 })))).toBe(
      'not-a-backup: This backup was made by a newer Restura (backup format v99). Update the app to restore it.'
    );
  });

  it('rejects a v2 document without stores or manifest', async () => {
    const doc = { format: BACKUP_FORMAT, version: BACKUP_VERSION, stores: {} };
    expect(await codeOf(openBackup(JSON.stringify(doc)))).toMatch(/no data section/);
  });

  it('flags every manifest tampering', async () => {
    const good = await buildBackupV2({ s: [row('s', { a: [1] }, 1)] }, { appVersion: '1' });
    const tampered = async (edit: (doc: Doc) => void) => {
      const doc = JSON.parse(JSON.stringify(good)) as Doc;
      edit(doc);
      return codeOf(openBackup(JSON.stringify(doc)));
    };
    expect(await tampered((d) => (d.manifest.gone = { ...d.manifest.s }))).toMatch(
      /"gone" \(listed in the manifest but missing/
    );
    expect(await tampered((d) => (d.stores.extra = []))).toMatch(/"extra" \(no manifest entry/);
    expect(await tampered((d) => (d.stores.s = { not: 'a list' }))).toMatch(/rows are not a list/);
    expect(await tampered((d) => (d.stores.s as unknown[]).push({ id: 'x' }))).toMatch(
      /hash mismatch/
    );
    expect(await tampered((d) => (d.manifest.s = { ...d.manifest.s, count: 5 }))).toMatch(
      /manifest summary mismatch/
    );
    expect(await tampered((d) => (d.manifest.s = { ...d.manifest.s, persistVersion: 2 }))).toMatch(
      /^tampered: .*summary mismatch/
    );
  });

  it('leaves out non-string createdAt and appVersion', async () => {
    const good = await buildBackupV2({}, { appVersion: '1' });
    const opened = await openBackup(JSON.stringify({ ...good, createdAt: 5, appVersion: null }));
    expect(opened).toEqual({ source: 'v2', verified: true, stores: {} });
  });

  it('reads v1 files, turning non-list tables into empty ones', async () => {
    expect(
      await openBackup(JSON.stringify({ version: 1, data: { a: [{ id: 'x' }], b: 'junk' } }))
    ).toEqual({
      source: 'v1',
      verified: false,
      stores: { a: [{ id: 'x' }], b: [] },
    });
    expect(await codeOf(openBackup(JSON.stringify({ version: 1, data: [] })))).toMatch(
      /no data section/
    );
  });
});

describe('openBackup encrypted header checks', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('needs a passphrase', async () => {
    expect(await codeOf(openBackup(envelope()))).toMatch(/^passphrase-required:/);
  });

  it('refuses an unknown KDF and out-of-range iterations', async () => {
    expect(await codeOf(openBackup(envelope({ kdf: 'scrypt' }), 'pw'))).toBe(
      'unsupported-kdf: This backup uses an unsupported key derivation.'
    );
    for (const iterations of ['600000', 600_000.5, MIN_PBKDF2_ITERATIONS - 1, 10_000_001]) {
      expect(await codeOf(openBackup(envelope({ iterations }), 'pw'))).toMatch(
        /^unsupported-kdf: .*outside the accepted range/
      );
    }
  });

  it('names a missing or undecodable header field', async () => {
    expect(await codeOf(openBackup(envelope({ salt: '' }), 'pw'))).toMatch(/\(missing salt\)/);
    expect(await codeOf(openBackup(envelope({ iv: 3 }), 'pw'))).toMatch(/\(missing iv\)/);
    expect(await codeOf(openBackup(envelope({ ciphertext: '%%%' }), 'pw'))).toMatch(
      /\(bad ciphertext\)/
    );
  });

  it('refuses a wrong-sized iv or a short salt', async () => {
    expect(await codeOf(openBackup(envelope({ iv: b64(8) }), 'pw'))).toMatch(/\(bad header\)/);
    expect(await codeOf(openBackup(envelope({ salt: b64(4) }), 'pw'))).toMatch(/\(bad header\)/);
  });

  it('reports missing WebCrypto as crypto-unavailable', async () => {
    vi.stubGlobal('crypto', { getRandomValues: <T>(a: T) => a });
    expect(
      await codeOf(serializeBackup(await buildBackupV2({}, { appVersion: '1' }), 'pw'))
    ).toMatch(/^crypto-unavailable:/);
  });
});
