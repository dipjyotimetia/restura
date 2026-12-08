// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const logError = vi.hoisted(() => vi.fn());
vi.mock('@shared/runtime/logger', () => ({
  createLogger: () => ({ error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

import { createValidatedListener } from '../boundary';

const TRUSTED = 'file:///Applications/Restura.app/Contents/Resources/dist/web/index.html';

function listenerEvent(url: string) {
  return { senderFrame: { url, parent: null } } as unknown as Electron.IpcMainEvent;
}

const Schema = z.object({ id: z.string(), n: z.number() });

describe('createValidatedListener onInvalid', () => {
  it('runs the handler, not onInvalid, for a valid payload', () => {
    const handler = vi.fn();
    const onInvalid = vi.fn();
    createValidatedListener(
      'test:ch',
      Schema,
      handler,
      onInvalid
    )(listenerEvent(TRUSTED), {
      id: 'a',
      n: 1,
    });
    expect(handler).toHaveBeenCalledWith(expect.anything(), { id: 'a', n: 1 });
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it('passes the raw input and validation message to onInvalid for a trusted sender', () => {
    const handler = vi.fn();
    const onInvalid = vi.fn();
    const event = listenerEvent(TRUSTED);
    createValidatedListener('test:ch', Schema, handler, onInvalid)(event, { id: 'a', n: 'x' });
    expect(handler).not.toHaveBeenCalled();
    expect(onInvalid.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "senderFrame": {
              "parent": null,
              "url": "file:///Applications/Restura.app/Contents/Resources/dist/web/index.html",
            },
          },
          {
            "id": "a",
            "n": "x",
          },
          "Invalid IPC payload for test:ch: n: Invalid input: expected number, received string",
        ],
      ]
    `);
  });

  it('never calls onInvalid for an untrusted sender', () => {
    const handler = vi.fn();
    const onInvalid = vi.fn();
    createValidatedListener(
      'test:ch',
      Schema,
      handler,
      onInvalid
    )(listenerEvent('https://attacker.example/'), { id: 'a', n: 'x' });
    expect(handler).not.toHaveBeenCalled();
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it('swallows a validation failure when no onInvalid is given', () => {
    expect(() =>
      createValidatedListener('test:ch', Schema, vi.fn())(listenerEvent(TRUSTED), null)
    ).not.toThrow();
  });
});

describe('createValidatedListener handler failures', () => {
  it('logs a synchronous handler throw', () => {
    logError.mockClear();
    createValidatedListener('test:ch', Schema, () => {
      throw new Error('sync boom');
    })(listenerEvent(TRUSTED), { id: 'a', n: 1 });
    expect(logError).toHaveBeenCalledWith('IPC listener error', {
      channel: 'test:ch',
      error: 'sync boom',
    });
  });

  it('logs an async handler rejection instead of leaving it unhandled', async () => {
    logError.mockClear();
    createValidatedListener('test:ch', Schema, async () => {
      throw new Error('async boom');
    })(listenerEvent(TRUSTED), { id: 'a', n: 1 });
    await vi.waitFor(() =>
      expect(logError).toHaveBeenCalledWith('IPC listener error', {
        channel: 'test:ch',
        error: 'async boom',
      })
    );
  });
});
