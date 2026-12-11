// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeepLinkController } from '../lifecycle/deep-link-handler';
import { createReloadTracker, rendererGoneAction } from '../lifecycle/renderer-recovery';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isReady: () => true },
  BrowserWindow: {
    fromWebContents: vi.fn(),
    getFocusedWindow: vi.fn(),
    getAllWindows: vi.fn(() => []),
  },
  dialog: {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  Menu: {},
  screen: {},
  shell: {},
}));

import { BrowserWindow } from 'electron';
import {
  boundsIntersectAnyDisplay,
  getOrCreateWindow,
  runWhenWindowLoaded,
  sanitizeWindowState,
} from '../window-manager';

function sender(id: number, focused = false) {
  let destroyed = false;
  let onDestroyed: () => void = () => {};
  const contents = {
    id,
    isDestroyed: () => destroyed,
    isFocused: () => focused,
    send: vi.fn(),
    once: vi.fn((_event: string, cb: () => void) => {
      onDestroyed = cb;
    }),
    destroy: () => {
      destroyed = true;
      onDestroyed();
    },
  };
  return contents;
}

describe('DeepLinkController with several windows (K-2)', () => {
  it('delivers to a live window after another ready window is destroyed', () => {
    const controller = new DeepLinkController();
    const a = sender(1);
    const b = sender(2);
    controller.ready(a as unknown as Electron.WebContents);
    controller.ready(b as unknown as Electron.WebContents);
    b.destroy();

    controller.receive('restura://settings?section=data');

    expect(a.send).toHaveBeenCalledTimes(1);
    expect(b.send).not.toHaveBeenCalled();
  });

  it('prefers the focused ready window', () => {
    const controller = new DeepLinkController();
    const a = sender(1, true);
    const b = sender(2, false);
    controller.ready(a as unknown as Electron.WebContents);
    controller.ready(b as unknown as Electron.WebContents);
    a.send.mockClear();
    b.send.mockClear();

    controller.receive('restura://settings?section=data');

    expect(a.send).toHaveBeenCalledTimes(1);
    expect(b.send).not.toHaveBeenCalled();
  });

  it('redelivers an unacknowledged link when its window is destroyed', () => {
    const controller = new DeepLinkController();
    const a = sender(1);
    const b = sender(2);
    controller.ready(a as unknown as Electron.WebContents);
    controller.ready(b as unknown as Electron.WebContents);
    // No window focused: the most recently ready one (b) holds the link.
    controller.receive('restura://settings?section=data');
    expect(b.send).toHaveBeenCalledTimes(1);
    expect(a.send).not.toHaveBeenCalled();
    b.destroy();

    expect(a.send).toHaveBeenCalledTimes(1);
  });
});

describe('window bounds validation (K-7)', () => {
  const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }];

  it('keeps a position that is on a connected display', () => {
    const state = { width: 1000, height: 700, x: 100, y: 100, isMaximized: false };
    expect(sanitizeWindowState(state, displays)).toEqual(state);
  });

  it('drops x/y when the saved monitor is gone', () => {
    const state = { width: 1000, height: 700, x: 2500, y: 100, isMaximized: false };
    expect(sanitizeWindowState(state, displays)).toEqual({
      width: 1000,
      height: 700,
      isMaximized: false,
    });
  });

  it('accepts a window that straddles two displays', () => {
    const two = [...displays, { x: 1920, y: 0, width: 1920, height: 1080 }];
    expect(boundsIntersectAnyDisplay({ x: 1500, y: 0, width: 1000, height: 700 }, two)).toBe(true);
  });
});

describe('renderer reload tracker (K-11)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refunds the reload budget after a stable load', () => {
    const t = createReloadTracker(1000);
    expect(rendererGoneAction(t.count(), 'crashed')).toBe('reload');
    t.recordReload();
    t.markLoaded();
    vi.advanceTimersByTime(1000);
    expect(rendererGoneAction(t.count(), 'crashed')).toBe('reload');
  });

  it('still gives up on a crash loop that dies before the load is stable', () => {
    const t = createReloadTracker(1000);
    t.recordReload();
    t.markLoaded();
    vi.advanceTimersByTime(500);
    t.markCrashed();
    vi.advanceTimersByTime(5000);
    expect(rendererGoneAction(t.count(), 'crashed')).toBe('give-up');
  });
});

describe('renderer reload tracker reset (K-11)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('clears the count and cancels a pending stability refund', () => {
    const t = createReloadTracker(1000);
    t.recordReload();
    t.markLoaded();
    t.reset();
    expect(t.count()).toBe(0);
    t.recordReload();
    vi.advanceTimersByTime(5000);
    // The cancelled timer must not refund the reload recorded after the reset.
    expect(t.count()).toBe(1);
  });
});

type FakeWindow = {
  isDestroyed: () => boolean;
  webContents: { isLoading: () => boolean; once: ReturnType<typeof vi.fn> };
  destroy: () => void;
};

function fakeWindow(loading: boolean): FakeWindow {
  let destroyed = false;
  return {
    isDestroyed: () => destroyed,
    webContents: { isLoading: () => loading, once: vi.fn() },
    destroy: () => {
      destroyed = true;
    },
  };
}

describe('deep-link target window (K-2, K-3)', () => {
  it('reuses the focused window instead of opening another', () => {
    const win = fakeWindow(false);
    vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValueOnce(win as never);
    expect(getOrCreateWindow(false)).toBe(win);
  });

  it('runs at once on a loaded window', () => {
    const win = fakeWindow(false);
    const fn = vi.fn();
    runWhenWindowLoaded(win as never, fn);
    expect(fn).toHaveBeenCalledWith(win);
  });

  it('waits for did-finish-load, and skips a window destroyed meanwhile', () => {
    const win = fakeWindow(true);
    const fn = vi.fn();
    runWhenWindowLoaded(win as never, fn);
    expect(fn).not.toHaveBeenCalled();
    const [event, onLoad] = win.webContents.once.mock.calls[0] as [string, () => void];
    expect(event).toBe('did-finish-load');
    onLoad();
    expect(fn).toHaveBeenCalledTimes(1);

    const gone = fakeWindow(true);
    const late = vi.fn();
    runWhenWindowLoaded(gone as never, late);
    gone.destroy();
    (gone.webContents.once.mock.calls[0]?.[1] as () => void)();
    expect(late).not.toHaveBeenCalled();
  });

  it('does nothing for a destroyed window', () => {
    const win = fakeWindow(false);
    win.destroy();
    const fn = vi.fn();
    runWhenWindowLoaded(win as never, fn);
    expect(fn).not.toHaveBeenCalled();
  });
});
