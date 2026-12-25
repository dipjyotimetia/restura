// @vitest-environment node
//
// "Send and download" through the real IPC handler, undici and file system:
// only the save dialog is a stub.
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  handle: vi.fn(),
  home: '',
  picked: undefined as string | undefined,
  dialog: vi.fn(),
  reveal: vi.fn(),
  window: {} as object | null,
}));

vi.mock('electron', () => ({
  app: { getPath: (name: string) => path.join(electron.home, name === 'home' ? '' : name) },
  BrowserWindow: { fromWebContents: () => electron.window },
  dialog: { showSaveDialog: electron.dialog },
  shell: { showItemInFolder: electron.reveal },
  ipcMain: { handle: electron.handle, removeHandler: vi.fn() },
  session: { defaultSession: { resolveProxy: vi.fn() } },
}));
vi.mock('../security/env-proxy', () => ({ resolveEnvProxy: () => undefined }));

import { EVENT, IPC } from '../../shared/channels';
import type { ElectronHttpResponse } from '../../types/api/protocols/http';
import { downloadTarget, stopDownloads, writeDownload } from '../handlers/http-download';
import { registerHttpHandlerIPC } from '../handlers/http-handler';
import { setExecutionPolicy } from '../security/execution-policy';

// macOS puts os.tmpdir() under /var, which the file policy refuses.
const TEMP = process.platform === 'win32' ? os.tmpdir() : '/tmp';
const MB = 1024 * 1024;
const BIG = Buffer.alloc(12 * MB, 'restura ');
let server: Server;
let base: string;
let folder: string;
const sent: unknown[] = [];

beforeAll(async () => {
  electron.home = await realpath(await mkdtemp(path.join(TEMP, 'restura-download-')));
  folder = path.join(electron.home, 'saved');
  await mkdir(folder);
  server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/big') {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': BIG.length });
      res.end(BIG);
    } else if (url === '/gzip') {
      res.writeHead(200, {
        'content-type': 'text/csv',
        'content-encoding': 'gzip',
        'content-disposition': 'attachment; filename="rows.csv"',
      });
      res.end(gzipSync(BIG));
    } else if (url === '/broken') {
      res.writeHead(200, { 'content-length': 2 * MB });
      res.write(BIG.subarray(0, MB));
      setTimeout(() => req.socket.destroy(), 100);
    } else if (url === '/hang') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('start');
    } else if (url === '/none') {
      res.writeHead(204).end();
    } else if (url === '/odd') {
      res.writeHead(500, { 'content-encoding': 'exotic' }).end('raw');
    } else if (url === '/empty-error') {
      res.writeHead(599).end();
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('no such file');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(electron.home, { recursive: true, force: true });
});

beforeEach(() => {
  setExecutionPolicy({
    security: { allowLocalhost: true, allowPrivateIPs: false },
    proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
    timeout: 30_000,
    tls: { verifySsl: true, serverCipherOrder: false },
    certificates: { clientCertificates: [], caCertificates: [] },
  });
  electron.handle.mockClear();
  electron.dialog.mockReset().mockImplementation(async () => ({
    canceled: electron.picked === undefined,
    filePath: electron.picked ?? '',
  }));
  electron.window = {};
  sent.length = 0;
  registerHttpHandlerIPC();
});

afterEach(() => {
  electron.picked = undefined;
});

const sender = {
  id: 7,
  isDestroyed: () => false,
  once: vi.fn(),
  send: (channel: string, payload: unknown) => {
    if (channel === EVENT.httpDownloadProgress) sent.push(payload);
  },
};

function invoke<T>(channel: string, payload: unknown, from: unknown = sender): Promise<T> {
  const handler = electron.handle.mock.calls.find((call) => call[0] === channel)?.[1];
  return handler(
    { sender: from, senderFrame: { url: 'file:///app/dist/web/index.html', parent: null } },
    payload
  );
}

const download = (url: string, extra: Record<string, unknown> = {}) =>
  invoke<ElectronHttpResponse>(IPC.http.download, {
    requestId: randomUUID(),
    method: 'GET',
    url: `${base}${url}`,
    ...extra,
  });

const pick = (name: string) => {
  electron.picked = path.join(folder, name);
};

const partials = async () => (await readdir(folder)).filter((name) => name.endsWith('.part'));

describe('http:download', () => {
  it('streams a body over the size limit into the picked file and can show it', async () => {
    pick('big.zip');
    const response = await download('/big', { maxResponseMb: 1 });
    expect(response).toMatchObject({
      status: 200,
      data: '',
      size: BIG.length,
      download: { state: 'saved', fileName: 'big.zip', path: electron.picked },
    });
    expect(response).not.toHaveProperty('regressionToken');
    expect((await readFile(path.join(folder, 'big.zip'))).equals(BIG)).toBe(true);
    expect(await partials()).toEqual([]);
    expect(electron.dialog.mock.calls[0]?.[1].defaultPath).toBe(
      path.join(electron.home, 'downloads', 'big.zip')
    );
    const requestId = response.download?.requestId;
    expect(sent.slice(0, 2)).toEqual([
      { requestId, phase: 'choosing', received: 0, total: BIG.length },
      { requestId, phase: 'saving', received: 0, total: BIG.length },
    ]);

    expect(await invoke(IPC.http.revealDownload, { requestId })).toEqual({ ok: true });
    expect(electron.reveal).toHaveBeenCalledWith(electron.picked);
    await rm(path.join(folder, 'big.zip'));
    expect(await invoke(IPC.http.revealDownload, { requestId })).toMatchObject({ ok: false });
    expect(await invoke(IPC.http.revealDownload, { requestId: randomUUID() })).toMatchObject({
      ok: false,
    });
  });

  it('saves decompressed bytes under the server’s file name, with no total to show', async () => {
    pick('rows.csv');
    electron.window = null;
    const response = await download('/gzip');
    expect(response.size).toBe(BIG.length);
    expect(electron.dialog.mock.calls[0]?.[0].defaultPath).toMatch(/rows\.csv$/);
    expect((await readFile(path.join(folder, 'rows.csv'))).length).toBe(BIG.length);
    expect(sent[0]).not.toHaveProperty('total');
  });

  it('keeps nothing when the dialog is closed', async () => {
    const response = await download('/big');
    expect(response).toMatchObject({ status: 200, size: 0, download: { state: 'dismissed' } });
  });

  it('shows an error response, with its status, instead of asking for a file', async () => {
    pick('error.txt');
    const response = await download('/missing');
    expect(response).toMatchObject({
      status: 404,
      data: 'no such file',
      bodyNotice:
        'Not saved to a file: the server answered 404 Not Found. Its response is shown below.',
    });
    expect(response).not.toHaveProperty('download');
    expect((await download('/odd')).bodyNotice).toMatch(/500 Internal Server Error.*not decoded/);
    expect((await download('/empty-error')).bodyNotice).toBe(
      'Not saved to a file: the server answered 599 unknown.'
    );
    expect((await download('/none')).bodyNotice).toBe(
      'Not saved to a file: this response has no body.'
    );
    expect(electron.dialog).not.toHaveBeenCalled();
  });

  it('removes the partial file when the connection breaks', async () => {
    pick('broken.bin');
    await expect(download('/broken')).rejects.toThrow(
      /^Download not saved: the response broke off after 1\.0 MB/
    );
    expect(await readdir(folder)).not.toContain('broken.bin');
    expect(await partials()).toEqual([]);
  });

  it('removes the partial file on cancel, also while the dialog is open', async () => {
    pick('hang.txt');
    const requestId = randomUUID();
    const running = download('/hang', { requestId });
    await vi.waitFor(async () => expect(await partials()).toHaveLength(1));
    await invoke(IPC.http.cancel, { requestId });
    await expect(running).rejects.toThrow();
    expect(await partials()).toEqual([]);

    const second = randomUUID();
    electron.dialog.mockImplementation(async () => {
      await invoke(IPC.http.cancel, { requestId: second });
      return { canceled: false, filePath: path.join(folder, 'late.txt') };
    });
    await expect(download('/hang', { requestId: second })).rejects.toThrow();
    expect(await readdir(folder)).not.toContain('late.txt');
  });

  it('asks again when the picked folder is protected, and keeps the response', async () => {
    await mkdir(path.join(electron.home, '.ssh'), { recursive: true });
    const refused = path.join(electron.home, '.ssh', 'authorized_keys');
    electron.dialog.mockImplementationOnce(async () => ({ canceled: false, filePath: refused }));
    pick('second.zip');
    const response = await download('/big');
    expect(response).toMatchObject({ size: BIG.length, download: { fileName: 'second.zip' } });
    expect(await readdir(path.dirname(refused))).toEqual([]);

    const [first, second] = electron.dialog.mock.calls.map((call) => call[1]);
    expect(first).toMatchObject({ title: 'Save response' });
    expect(first).not.toHaveProperty('message');
    expect(second.title).toMatch(/does not write to that folder/);
    expect(second.message).toBe(second.title);
    expect(second.defaultPath).toBe(first.defaultPath);

    electron.dialog.mockImplementationOnce(async () => ({ canceled: false, filePath: refused }));
    electron.picked = undefined;
    expect((await download('/big')).download).toMatchObject({ state: 'dismissed' });
  });

  it.each(['destroyed', 'did-navigate'])(
    'removes the partial file when the window is gone (%s)',
    async (event) => {
      pick('window.txt');
      const window = Object.assign(new EventEmitter(), {
        id: event.length,
        isDestroyed: () => false,
        send: vi.fn(),
      });
      const running = invoke(
        IPC.http.download,
        { requestId: randomUUID(), method: 'GET', url: `${base}/hang` },
        window
      );
      await vi.waitFor(async () => expect(await partials()).toHaveLength(1));
      window.emit(event);
      await expect(running).rejects.toThrow();
      expect(await partials()).toEqual([]);
    }
  );

  it('has removed the partial files once stopDownloads resolves, as quit needs', async () => {
    pick('quit.txt');
    const settled = Promise.allSettled([download('/hang'), download('/hang')]);
    await vi.waitFor(async () => expect(await partials()).toHaveLength(2));
    await stopDownloads();
    expect(await partials()).toEqual([]);
    expect((await settled).map((result) => result.status)).toEqual(['rejected', 'rejected']);
    await stopDownloads();
  });

  it('rejects a limit above the maximum before sending anything', async () => {
    await expect(download('/big', { maxResponseMb: 201 })).rejects.toThrow();
    await expect(download('/big', { maxResponseMb: 1.5 })).rejects.toThrow();
  });
});

describe('http:request — maxResponseMb', () => {
  const request = (extra: Record<string, unknown>) =>
    invoke<ElectronHttpResponse>(IPC.http.request, {
      requestId: randomUUID(),
      method: 'GET',
      url: `${base}/gzip`,
      ...extra,
    });

  it('counts decompressed bytes against the user’s limit, 10 MB without one', async () => {
    expect((await request({ maxResponseMb: 12 })).size).toBe(BIG.length);
    await expect(request({ maxResponseMb: 11 })).rejects.toThrow('Response too large (max 11MB)');
    await expect(request({})).rejects.toThrow('Response too large (max 10MB)');
  });
});

describe('downloadTarget', () => {
  it('follows the folder’s symlinks and refuses protected places behind them', async () => {
    const link = path.join(electron.home, 'link');
    await symlink(folder, link);
    expect(await downloadTarget(path.join(link, 'a.txt'))).toBe(path.join(folder, 'a.txt'));
    expect(await downloadTarget('relative.txt')).toBeNull();
    expect(await downloadTarget('/etc/a.txt')).toBeNull();
    expect(await downloadTarget('/no/such/folder/a.txt')).toBeNull();
  });

  it('names a symlink itself, inside and outside home, never what it points at', async () => {
    const drive = await realpath(await mkdtemp(path.join(TEMP, 'restura-drive-')));
    for (const [from, to] of [
      [folder, folder],
      [folder, drive],
      [drive, folder],
    ] as const) {
      const link = path.join(from, 'link.txt');
      const real = path.join(to, 'real.txt');
      await writeFile(real, 'untouched');
      await symlink(real, link);
      expect(await downloadTarget(link)).toBe(link);
      const body = new Response('new').body as ReadableStream<Uint8Array>;
      await writeDownload(body, link, () => undefined);
      expect(await readFile(real, 'utf8')).toBe('untouched');
      expect(await readFile(link, 'utf8')).toBe('new');
      await rm(link);
      await rm(real);
    }
    await rm(drive, { recursive: true });
  });

  it('keeps the protected places of a home that is itself a symlink', async () => {
    const real = electron.home;
    const linked = `${real}-link`;
    await mkdir(path.join(real, '.aws'));
    await symlink(real, linked);
    electron.home = linked;
    try {
      expect(await downloadTarget(path.join(linked, '.aws', 'config'))).toBeNull();
      expect(await downloadTarget(path.join(real, '.aws', 'config'))).toBeNull();
      expect(await downloadTarget(path.join(linked, 'saved', 'a.txt'))).toBe(
        path.join(folder, 'a.txt')
      );
    } finally {
      electron.home = real;
      await rm(linked);
    }
  });

  it('allows a folder outside home, such as an external drive', async () => {
    const drive = await realpath(await mkdtemp(path.join(TEMP, 'restura-drive-')));
    expect(await downloadTarget(path.join(drive, 'a.txt'))).toBe(path.join(drive, 'a.txt'));
    await mkdir(path.join(drive, '.git'));
    expect(await downloadTarget(path.join(drive, '.git', 'config'))).toBeNull();
    expect(await downloadTarget(path.join(drive, 'x.pth'))).toBeNull();
    await rm(drive, { recursive: true });
  });
});

describe('writeDownload', () => {
  const failing = (error: unknown) =>
    new ReadableStream<Uint8Array>({
      start: (controller) => controller.error(error),
    });
  const fsError = (code: string, syscall: string) =>
    Object.assign(new Error(`${code}: ${syscall} failed`), { code, syscall });

  it.each([
    [fsError('ENOSPC', 'write'), 'Download not saved: the disk is full.'],
    [fsError('EACCES', 'open'), 'Download not saved: you can’t write to that folder.'],
    [fsError('ENAMETOOLONG', 'open'), 'Download not saved: ENAMETOOLONG: open failed'],
    [
      new Error('terminated'),
      'Download not saved: the response broke off after 0.0 MB (terminated).',
    ],
  ])('says why in words (%s)', async (error, message) => {
    const target = path.join(folder, 'failed.bin');
    await expect(writeDownload(failing(error), target, () => undefined)).rejects.toThrow(message);
    expect(await partials()).toEqual([]);
  });

  it('leaves the file that was there until the new one is complete', async () => {
    const target = path.join(folder, 'kept.txt');
    await writeFile(target, 'old');
    await expect(
      writeDownload(failing(new Error('gone')), target, () => undefined)
    ).rejects.toThrow();
    expect(await readFile(target, 'utf8')).toBe('old');
    const body = new Response('new').body as ReadableStream<Uint8Array>;
    expect(await writeDownload(body, target, () => undefined)).toBe(3);
    expect(await readFile(target, 'utf8')).toBe('new');
  });
});
