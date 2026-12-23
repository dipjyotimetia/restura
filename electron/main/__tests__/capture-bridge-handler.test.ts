// @vitest-environment node
import type { BrowserWindow } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }));

import { startCaptureBridge, stopCaptureBridge } from '../handlers/capture-bridge-handler';
import {
  bridgePayloadSchema,
  isAuthorized,
  isLoopbackRequest,
} from '../handlers/capture-bridge-protocol';

const TOKEN = 'a'.repeat(43);

describe('isAuthorized', () => {
  it('accepts the exact bearer token', () => {
    expect(isAuthorized({ authorization: `Bearer ${TOKEN}` }, TOKEN)).toBe(true);
  });
  it('rejects a missing token', () => {
    expect(isAuthorized({}, TOKEN)).toBe(false);
  });
  it('rejects a wrong token', () => {
    expect(isAuthorized({ authorization: 'Bearer nope' }, TOKEN)).toBe(false);
  });
  it('rejects when no token is configured', () => {
    expect(isAuthorized({ authorization: `Bearer ${TOKEN}` }, '')).toBe(false);
  });
});

describe('isLoopbackRequest', () => {
  it('accepts a loopback host header and no origin', () => {
    expect(isLoopbackRequest({ host: '127.0.0.1:7321' })).toBe(true);
  });
  it('accepts a chrome-extension origin', () => {
    expect(isLoopbackRequest({ host: '127.0.0.1:7321', origin: 'chrome-extension://abcdef' })).toBe(
      true
    );
  });
  it('rejects a remote web origin (DNS-rebind / CSRF defence)', () => {
    expect(isLoopbackRequest({ host: '127.0.0.1:7321', origin: 'http://evil.com' })).toBe(false);
  });
  it('rejects a non-loopback host', () => {
    expect(isLoopbackRequest({ host: 'evil.com' })).toBe(false);
  });
});

describe('bridgePayloadSchema', () => {
  it('accepts a minimal valid session', () => {
    const parsed = bridgePayloadSchema.safeParse({
      session: {
        id: 's1',
        createdAt: 0,
        exchanges: [
          {
            id: '1',
            protocol: 'rest',
            method: 'GET',
            url: 'https://api.example.com/x',
            startedAt: 0,
            request: { headers: [] },
          },
        ],
      },
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects a malformed session', () => {
    expect(bridgePayloadSchema.safeParse({ session: { id: 's1' } }).success).toBe(false);
  });

  it('rejects an unknown protocol', () => {
    const parsed = bridgePayloadSchema.safeParse({
      session: {
        id: 's1',
        createdAt: 0,
        exchanges: [
          {
            id: '1',
            protocol: 'telnet',
            method: 'GET',
            url: 'x',
            startedAt: 0,
            request: { headers: [] },
          },
        ],
      },
    });
    expect(parsed.success).toBe(false);
  });
});

describe('capture bridge /ingest delivery', () => {
  const payload = {
    session: {
      id: 's1',
      createdAt: 0,
      exchanges: [
        {
          id: '1',
          protocol: 'rest',
          method: 'GET',
          url: 'https://api.example.com/x',
          startedAt: 0,
          request: { headers: [] },
        },
      ],
    },
  };

  afterEach(async () => {
    await stopCaptureBridge();
  });

  async function ingest(getMainWindow: () => BrowserWindow | null) {
    const { status, token } = await startCaptureBridge(getMainWindow);
    const res = await fetch(`http://127.0.0.1:${status.port}/ingest`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: await res.json() };
  }

  it('delivers to the main window and replies 200', async () => {
    const send = vi.fn();
    const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send } };
    expect(await ingest(() => win as unknown as BrowserWindow)).toEqual({
      status: 200,
      body: { ok: true, items: 1 },
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it('answers 413 to a body over the limit instead of dropping the connection', async () => {
    const { status, token } = await startCaptureBridge(() => null);
    const res = await fetch(`http://127.0.0.1:${status.port}/ingest`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: 'x'.repeat(17 * 1024 * 1024),
    });
    expect(res.status).toBe(413);
  });

  it('replies 503 when there is no window to receive the capture', async () => {
    const destroyed = {
      isDestroyed: () => true,
      webContents: { isDestroyed: () => true, send: vi.fn() },
    };
    expect([
      await ingest(() => null),
      await ingest(() => destroyed as unknown as BrowserWindow),
    ]).toMatchInlineSnapshot(`
      [
        {
          "body": {
            "error": "no window available to receive the capture",
          },
          "status": 503,
        },
        {
          "body": {
            "error": "no window available to receive the capture",
          },
          "status": 503,
        },
      ]
    `);
    expect(destroyed.webContents.send).not.toHaveBeenCalled();
  });
});
