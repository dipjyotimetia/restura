// @vitest-environment node

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  send: vi.fn(),
  app: {
    getPath: () => electron.userData,
    relaunch: vi.fn(),
    quit: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => true, webContents: { send: electron.send } },
      { isDestroyed: () => false, webContents: { send: electron.send } },
    ],
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) =>
      electron.handlers.set(channel, handler),
  },
}));
vi.mock('electron', () => electron);
vi.mock('../../ipc/ipc-validators', async () => {
  const { z } = await import('zod');
  return {
    NoInputSchema: z.undefined(),
    createValidatedHandler:
      (_channel: string, schema: import('zod').ZodType, handler: (input: unknown) => unknown) =>
      async (_event: unknown, input: unknown) =>
        handler(schema.parse(input)),
  };
});
const consent = vi.hoisted(() => ({ recorded: true, enabled: false }));
vi.mock('../../lifecycle/telemetry-consent', () => ({
  hasRecordedConsentSync: () => consent.recorded,
  readConsentSync: () => consent.enabled,
}));

import { createResilientStore } from '../resilient-store';
import { protectSavedData, registerSavedDataIPC } from '../saved-data-handler';

const call = (channel: string, input?: unknown) => electron.handlers.get(channel)?.({}, input);
let argv: string[];

beforeEach(() => {
  argv = process.argv;
  // One guard per process, so every test shares its folder.
  electron.userData ||= fs.mkdtempSync(path.join(os.tmpdir(), 'saved-data-ipc-'));
  vi.clearAllMocks();
});
afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
});

describe('saved-data IPC', () => {
  it('answers a report with the problem and an earlier opt-out', async () => {
    fs.mkdirSync(path.join(electron.userData, 'IndexedDB'), { recursive: true });
    protectSavedData();
    registerSavedDataIPC();
    expect(await call('saved-data:report', { status: 'open', rows: 3 })).toEqual({
      problem: null,
      optedOutOfErrorReports: true,
    });
    consent.enabled = true;
    expect(await call('saved-data:report', { status: 'unopenable' })).toMatchObject({
      problem: { kind: 'unopenable' },
      optedOutOfErrorReports: false,
    });
    await call('saved-data:dismiss');
    await expect(call('saved-data:report', { status: 'open', rows: -1 })).rejects.toThrow();
  });

  it('restarts the file the user started, without replaying a link', async () => {
    process.argv = ['restura', '--flag', 'restura://settings?section=data'];
    await call('saved-data:restart', 'start-empty');
    expect(electron.app.relaunch).toHaveBeenCalledWith({ args: ['--flag'] });
    vi.stubEnv('APPIMAGE', '/home/me/Restura.AppImage');
    await call('saved-data:restart', 'restore');
    expect(electron.app.relaunch).toHaveBeenLastCalledWith({
      args: ['--flag'],
      execPath: '/home/me/Restura.AppImage',
    });
    expect(electron.app.quit).toHaveBeenCalledTimes(2);
  });

  it('names an encrypted store file that had to be reset, and tells open windows', async () => {
    const stop = registerSavedDataIPC();
    fs.writeFileSync(path.join(electron.userData, 'restura-secret-handles.json'), 'cut o');
    createResilientStore({
      name: 'restura-secret-handles',
      cwd: electron.userData,
      encryptionKey: 'k'.repeat(64),
    });
    expect(electron.send).toHaveBeenCalled();
    const { folder, files } = (await call('saved-data:reset-files')) as {
      folder: string;
      files: Array<{ store: string; keptAs: string }>;
    };
    expect(folder).toBe(electron.userData);
    expect(files).toEqual([
      {
        store: 'restura-secret-handles',
        keptAs: expect.stringMatching(/^restura-secret-handles\.corrupt-/),
      },
    ]);
    expect(fs.existsSync(path.join(folder, files[0]?.keptAs ?? ''))).toBe(true);
    await call('saved-data:delete-copies');
    expect(fs.existsSync(path.join(folder, files[0]?.keptAs ?? ''))).toBe(false);
    stop();
  });
});
