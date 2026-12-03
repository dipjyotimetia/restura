// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    on: vi.fn((channel: string, fn: (...args: unknown[]) => void) => {
      h.listeners.set(channel, fn);
    }),
  },
  BrowserWindow: {
    fromWebContents: vi.fn((sender: { win?: unknown }) => sender.win ?? null),
  },
}));

vi.mock('../ipc/ipc-validators', () => ({
  NoInputSchema: {},
  createValidatedListener:
    (_channel: string, _schema: unknown, handler: (e: unknown, i: unknown) => void) =>
    (event: unknown) =>
      handler(event, undefined),
}));

import { IPC } from '../../shared/channels';
import { registerWindowControlsIPC } from '../lifecycle/window-controls';

function win() {
  return {
    isDestroyed: () => false,
    isMaximized: vi.fn(() => false),
    minimize: vi.fn(),
    maximize: vi.fn(),
    unmaximize: vi.fn(),
    close: vi.fn(),
  };
}

describe('window controls target the sender (K-10)', () => {
  beforeEach(() => h.listeners.clear());

  it('acts on the window that sent the request, not the focused one', () => {
    const focused = win();
    const sending = win();
    registerWindowControlsIPC(() => focused as never);

    h.listeners.get(IPC.window.minimize)?.({ sender: { win: sending } });
    h.listeners.get(IPC.window.maximize)?.({ sender: { win: sending } });
    h.listeners.get(IPC.window.close)?.({ sender: { win: sending } });

    expect(sending.minimize).toHaveBeenCalledOnce();
    expect(sending.maximize).toHaveBeenCalledOnce();
    expect(sending.close).toHaveBeenCalledOnce();
    expect(focused.minimize).not.toHaveBeenCalled();
    expect(focused.maximize).not.toHaveBeenCalled();
    expect(focused.close).not.toHaveBeenCalled();
  });
});
