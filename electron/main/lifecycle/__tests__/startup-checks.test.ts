// @vitest-environment node

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  userData: '',
  app: {
    getPath: vi.fn(() => electron.userData),
    quit: vi.fn(),
    exit: vi.fn(),
    whenReady: vi.fn(() => Promise.resolve()),
  },
  dialog: { showErrorBox: vi.fn() },
}));
vi.mock('electron', () => electron);

import { profileWriteProblem, quitOnSignals, quitWithoutInstanceLock } from '../startup-checks';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'restura-startup-'));
  electron.userData = dir;
  vi.clearAllMocks();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('a refused single-instance lock', () => {
  it('quits quietly when another copy is running', async () => {
    await quitWithoutInstanceLock();
    expect(electron.app.quit).toHaveBeenCalledOnce();
    expect(electron.dialog.showErrorBox).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('names the folder when Restura cannot write to it', async () => {
    electron.userData = path.join(dir, 'missing');
    expect(profileWriteProblem()).toMatch(/ENOENT/);
    await quitWithoutInstanceLock();
    expect(electron.dialog.showErrorBox).toHaveBeenCalledWith(
      'Restura cannot start',
      expect.stringContaining(electron.userData)
    );
    expect(electron.app.exit).toHaveBeenCalledWith(1);
    expect(electron.app.quit).not.toHaveBeenCalled();
  });
});

it('quits the normal way on SIGTERM, SIGINT and SIGHUP', () => {
  const on = vi.spyOn(process, 'on').mockReturnValue(process);
  quitOnSignals();
  expect(on.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM', 'SIGINT', 'SIGHUP']);
  for (const [, listener] of on.mock.calls) (listener as () => void)();
  expect(electron.app.quit).toHaveBeenCalledTimes(3);
  on.mockRestore();
});
