// @vitest-environment node
//
// The download target policy with Windows paths: `node:path` is its win32 half
// and every folder exists.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('node:path', async (original) => {
  const { win32 } = await original<typeof import('node:path')>();
  return { ...win32, win32, posix: win32, default: win32 };
});
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  realpath: async (file: string) => file,
}));
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      ({
        home: 'C:\\Users\\me',
        documents: 'D:\\Papers',
        userData: 'C:\\Users\\me\\AppData\\Roaming\\Restura',
      })[name],
  },
  BrowserWindow: {},
  dialog: {},
  ipcMain: {},
  shell: {},
}));

import { downloadTarget } from '../handlers/http-download';

const platform = process.platform;
beforeAll(() => Object.defineProperty(process, 'platform', { value: 'win32' }));
afterAll(() => Object.defineProperty(process, 'platform', { value: platform }));

describe('downloadTarget on Windows', () => {
  it.each(['E:\\big.zip', 'E:\\exports\\big.zip', 'C:\\Users\\me\\Downloads\\big.zip'])(
    'accepts %s',
    async (picked) => {
      expect(await downloadTarget(picked)).toBe(picked);
    }
  );

  it.each([
    'E:\\',
    'C:\\Windows\\big.zip',
    'c:\\program files\\app\\big.zip',
    'C:\\Users\\me\\.ssh\\config',
    'E:\\.git',
    'D:\\Papers\\PowerShell\\big.zip',
    'E:\\big.zip:stream',
  ])('refuses %s', async (picked) => {
    expect(await downloadTarget(picked)).toBeNull();
  });
});
