// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.doUnmock('@shared/sync/crypto');
  vi.resetModules();
});

describe('encrypted backup when the crypto chunk cannot load', () => {
  it('reports crypto-unavailable, never a wrong passphrase', async () => {
    const real = await import('../backup');
    const doc = await real.buildBackupV2({ history: [] }, { appVersion: '1.0.0' });
    const text = await real.serializeBackup(doc, 'correct horse battery');

    vi.resetModules();
    vi.doMock('@shared/sync/crypto', () => {
      throw new Error('Failed to fetch dynamically imported module');
    });
    const { openBackup, BackupError } = await import('../backup');

    const err = await openBackup(text, 'correct horse battery').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackupError);
    expect((err as InstanceType<typeof BackupError>).code).toBe('crypto-unavailable');
  });
});
