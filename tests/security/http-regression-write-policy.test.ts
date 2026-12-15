// @vitest-environment node
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => ({ root: '', home: '', userData: '', documents: '' }));
const handlers = vi.hoisted(() => new Map<string, (...a: unknown[]) => Promise<unknown>>());
const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showMessageBox: vi.fn() }));

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      name === 'home'
        ? paths.home
        : name === 'userData'
          ? paths.userData
          : name === 'documents'
            ? paths.documents
            : paths.root,
    getVersion: () => '1.0.0',
  },
  ipcMain: {
    handle: (ch: string, fn: (...a: unknown[]) => Promise<unknown>) => handlers.set(ch, fn),
    on: vi.fn(),
  },
  dialog,
  shell: { openExternal: vi.fn() },
  BrowserWindow: { fromWebContents: () => ({}) },
}));

import { resolveCheckedPath } from '../../electron/main/storage/file-operations';
import { registerHttpRegressionIPC } from '../../electron/main/storage/http-regression-case';
import {
  regressionStatus,
  rememberRegressionStatus,
} from '../../electron/main/storage/regression-observations';

const trusted = { sender: { id: 1 }, senderFrame: { url: 'file:///app/dist/web/index.html' } };
let collection: string;

const save = (input: Record<string, unknown>) =>
  handlers.get('fs:saveHttpRegression')?.(trusted, input) as Promise<{
    ok: boolean;
    reason?: string;
    outcome?: string;
    file?: string;
  }>;
const request = (token: string, collectionDirectory = collection) => ({
  collectionDirectory,
  requestPath: ['Orders', 'Read order'],
  token,
  expectedStatus: 200,
});
const artifacts = () => {
  const dir = path.join(path.dirname(collection), 'restura-regressions');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

beforeAll(() => {
  paths.root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'restura-hrwp-')));
  paths.home = path.join(paths.root, 'home');
  paths.userData = path.join(paths.root, 'userData');
  paths.documents = path.join(paths.home, 'Documents');
  const repo = path.join(paths.documents, 'repo');
  collection = path.join(repo, 'api', 'collection');
  for (const d of [paths.userData, collection, path.join(repo, '.git')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(path.join(collection, 'opencollection.yml'), 'synthetic');
  registerHttpRegressionIPC(resolveCheckedPath);
});
afterAll(() => fs.rmSync(paths.root, { recursive: true, force: true }));
beforeEach(() => {
  dialog.showOpenDialog.mockReset();
  dialog.showMessageBox.mockReset();
  dialog.showOpenDialog.mockImplementation(async () => ({
    canceled: false,
    filePaths: [collection],
  }));
  dialog.showMessageBox.mockResolvedValue({ response: 0 });
  fs.rmSync(path.join(path.dirname(collection), 'restura-regressions'), {
    recursive: true,
    force: true,
  });
});

describe('save HTTP regression IPC', () => {
  it('refuses a token main did not issue to this window', async () => {
    const other = rememberRegressionStatus(2, 500);
    expect(await save(request(other))).toEqual({ ok: false, reason: 'receipt-expired' });
    expect(await save(request('82a2037d-019a-4664-bf5b-262c4083b342'))).toEqual({
      ok: false,
      reason: 'receipt-expired',
    });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('refuses a collection folder the write policy blocks before showing any dialog', async () => {
    const blocked = path.join(paths.home, '.ssh', 'collection');
    const token = rememberRegressionStatus(1, 500);
    expect(await save(request(token, blocked))).toEqual({
      ok: false,
      reason: 'unsafe-destination',
    });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(paths.home, '.ssh'))).toBe(false);
  });

  it('writes nothing when the folder dialog is cancelled or another folder is picked', async () => {
    const token = rememberRegressionStatus(1, 500);
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await save(request(token))).toEqual({ ok: false, reason: 'cancelled' });
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [paths.documents] });
    expect(await save(request(token))).toEqual({ ok: false, reason: 'folder-changed' });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    expect(artifacts()).toEqual([]);
    expect(regressionStatus(1, token)).toBe(500);
  });

  it('shows the exact file before writing and keeps the receipt on cancel', async () => {
    const token = rememberRegressionStatus(1, 500);
    dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
    expect(await save(request(token))).toEqual({ ok: false, reason: 'cancelled' });
    const detail = dialog.showMessageBox.mock.calls[0]?.[1]?.detail as string;
    expect(detail).toMatch(/^File: api\/restura-regressions\/[a-f0-9]{64}\.json$/m);
    expect(detail).toContain('Request: Orders / Read order');
    expect(detail).toContain('Observed HTTP status 500, expected 200.');
    expect(artifacts()).toEqual([]);
    expect(regressionStatus(1, token)).toBe(500);
  });

  it('writes once after confirmation and spends the receipt', async () => {
    const token = rememberRegressionStatus(1, 500);
    const result = await save(request(token));
    expect(result).toMatchObject({ ok: true, outcome: 'written' });
    expect(artifacts()).toEqual([result.file?.split('/').at(-1)]);
    expect(regressionStatus(1, token)).toBeUndefined();
    expect(await save(request(token))).toEqual({ ok: false, reason: 'receipt-expired' });
    // A later receipt for the same status pair finds the case already saved.
    expect(await save(request(rememberRegressionStatus(1, 500)))).toEqual({
      ok: true,
      outcome: 'duplicate',
      file: result.file,
    });
  });

  it('rejects renderer input that carries a body or chooses IDs', async () => {
    const token = rememberRegressionStatus(1, 500);
    await expect(save({ ...request(token), body: 'secret' })).rejects.toThrow();
    await expect(save({ ...request(token), collectionId: 'chosen' })).rejects.toThrow();
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });
});
