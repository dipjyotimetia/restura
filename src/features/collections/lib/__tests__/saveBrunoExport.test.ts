import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveBrunoExport } from '../saveBrunoExport';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const selectDirectory = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  getElectronAPI: () => ({ collections: { selectDirectory } }),
}));

describe('saveBrunoExport', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [new Error('disk gone'), 'Bruno export failed: disk gone'],
    ['bridge closed', 'Bruno export failed: bridge closed'],
  ])('says why when the desktop side throws %s', async (thrown, message) => {
    selectDirectory.mockRejectedValue(thrown);
    expect(await saveBrunoExport('C', [], vi.fn())).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(message);
    expect(toast.success).not.toHaveBeenCalled();
  });
});
