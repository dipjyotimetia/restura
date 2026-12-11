// @vitest-environment node
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import {
  __resetQuitGuardForTests,
  installQuitGuard,
  prepareToClose,
  type QuitGuardUi,
  QuitRequester,
} from '../quit-guard';

const electron = vi.hoisted(() => ({
  appListeners: new Map<string, (...args: unknown[]) => void>(),
  updaterListeners: new Map<string, (...args: unknown[]) => void>(),
  ipcHandlers: new Map<string, (...args: unknown[]) => unknown>(),
  windows: [] as unknown[],
  quit: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      electron.appListeners.set(event, listener);
    },
    quit: electron.quit,
  },
  autoUpdater: {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      electron.updaterListeners.set(event, listener);
    },
  },
  BrowserWindow: {
    getAllWindows: () => electron.windows,
    getFocusedWindow: () => null,
  },
  dialog: { showMessageBox: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      electron.ipcHandlers.set(channel, handler);
    },
  },
}));

type Parser = { parse: (input: unknown) => unknown };
type Handler = (input: unknown, event: unknown) => unknown;

// Skip the trusted-sender check (no real frames here); keep schema validation.
vi.mock('../../ipc/ipc-validators', () => ({
  NoInputSchema: { parse: () => undefined },
  createValidatedEventHandler: (_channel: string, schema: Parser, handler: Handler) => {
    return async (event: unknown, input?: unknown) => handler(schema.parse(input), event);
  },
}));

class FakeContents extends EventEmitter {
  destroyed = false;
  readonly send = vi.fn();
  readonly id: number;
  constructor(id: number) {
    super();
    this.id = id;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  destroy(): void {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

function contents(id: number): WebContents & FakeContents {
  return new FakeContents(id) as unknown as WebContents & FakeContents;
}

/** Request id of the last quit request sent to `target`. */
function lastRequest(target: FakeContents): { requestId: string; phase: string } {
  const call = target.send.mock.calls.at(-1);
  return call?.[1] as { requestId: string; phase: string };
}

const edited = { collectionId: 'c1', name: 'Edited API', directoryPath: '/repo/c1' };

interface FakeUi {
  promptUnsaved: Mock<QuitGuardUi['promptUnsaved']>;
  confirmSaveFailures: Mock<QuitGuardUi['confirmSaveFailures']>;
}

function ui(choice: 'save' | 'discard' | 'cancel'): FakeUi {
  return {
    promptUnsaved: vi.fn<QuitGuardUi['promptUnsaved']>(async () => choice),
    confirmSaveFailures: vi.fn<QuitGuardUi['confirmSaveFailures']>(async () => 'cancel'),
  };
}

/** A requester whose windows answer each phase from a script. */
function scripted(answers: Record<string, { unsaved: unknown[]; failures?: unknown[] } | null>) {
  const asked: Array<{ id: number; phase: string }> = [];
  const requester = {
    ask: vi.fn(async (target: WebContents, phase: string) => {
      asked.push({ id: target.id, phase });
      const answer = answers[`${target.id}:${phase}`];
      if (answer === null) return null;
      return {
        requestId: 'x',
        ok: !answer?.failures,
        unsaved: answer?.unsaved ?? [],
        ...(answer?.failures ? { failures: answer.failures } : {}),
      } as never;
    }),
  };
  return { requester, asked };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('QuitRequester', () => {
  it('accepts a reply only from the window it asked', async () => {
    const requester = new QuitRequester();
    const asked = contents(1);
    const other = contents(2);
    const pending = requester.ask(asked, 'flush', 1000);
    const { requestId, phase } = lastRequest(asked);
    expect(asked.send).toHaveBeenCalledWith('quit:request', { requestId, phase: 'flush' });
    expect(phase).toBe('flush');

    requester.receive(other, { requestId, ok: true, unsaved: [edited] });
    requester.receive(asked, { requestId, ok: true, unsaved: [] });
    await expect(pending).resolves.toEqual({ requestId, ok: true, unsaved: [] });
  });

  it('resolves null when the window does not answer in time', async () => {
    vi.useFakeTimers();
    const requester = new QuitRequester();
    const pending = requester.ask(contents(1), 'flush', 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toBeNull();
  });

  it('resolves null when the window goes away', async () => {
    const requester = new QuitRequester();
    const target = contents(1);
    const pending = requester.ask(target, 'save', 1000);
    target.destroy();
    await expect(pending).resolves.toBeNull();
  });

  it('only counts windows whose renderer said it answers', () => {
    const requester = new QuitRequester();
    const target = contents(1);
    expect(requester.isReady(target)).toBe(false);
    requester.markReady(target);
    expect(requester.isReady(target)).toBe(true);
    target.destroy();
    expect(requester.isReady(target)).toBe(false);
  });
});

describe('prepareToClose', () => {
  const a = contents(1);
  const b = contents(2);
  const onQuit = { prompt: true, action: 'quit' as const };
  const closeLast = { prompt: true, action: 'close' as const };
  const closeOneOfMany = { prompt: false, action: 'close' as const };

  it('closes without asking when nothing is unsaved', async () => {
    const { requester } = scripted({});
    const dialogs = ui('save');
    const outcome = await prepareToClose(requester, [a, b], onQuit, dialogs);
    expect(outcome).toBe('proceed');
    expect(dialogs.promptUnsaved).not.toHaveBeenCalled();
  });

  it('only flushes when another window keeps the state', async () => {
    const { requester, asked } = scripted({ '1:flush': { unsaved: [edited] } });
    const dialogs = ui('save');
    const outcome = await prepareToClose(requester, [a], closeOneOfMany, dialogs);
    expect(outcome).toBe('proceed');
    expect(dialogs.promptUnsaved).not.toHaveBeenCalled();
    expect(asked).toEqual([{ id: 1, phase: 'flush' }]);
  });

  it('cancel keeps the app open and saves nothing', async () => {
    const { requester, asked } = scripted({ '1:flush': { unsaved: [edited] } });
    const dialogs = ui('cancel');
    const outcome = await prepareToClose(requester, [a, b], onQuit, dialogs);
    expect(outcome).toBe('cancel');
    expect(dialogs.promptUnsaved).toHaveBeenCalledWith([edited], 'quit');
    expect(asked.map((entry) => entry.phase)).toEqual(['flush', 'flush']);
  });

  it("Don't Save asks only the windows holding unsaved collections to discard", async () => {
    const { requester, asked } = scripted({ '2:flush': { unsaved: [edited] } });
    const dialogs = ui('discard');
    const outcome = await prepareToClose(requester, [a, b], onQuit, dialogs);
    expect(outcome).toBe('proceed');
    const discards = asked.filter((entry) => entry.phase === 'discard');
    expect(discards).toEqual([{ id: 2, phase: 'discard' }]);
  });

  it('lists each unsaved collection once across windows', async () => {
    const { requester } = scripted({
      '1:flush': { unsaved: [edited] },
      '2:flush': { unsaved: [edited] },
    });
    const dialogs = ui('cancel');
    await prepareToClose(requester, [a, b], onQuit, dialogs);
    expect(dialogs.promptUnsaved).toHaveBeenCalledWith([edited], 'quit');
  });

  it('Save closes when every save landed', async () => {
    const { requester } = scripted({ '1:flush': { unsaved: [edited] }, '1:save': { unsaved: [] } });
    const dialogs = ui('save');
    const outcome = await prepareToClose(requester, [a], closeLast, dialogs);
    expect(outcome).toBe('proceed');
    expect(dialogs.confirmSaveFailures).not.toHaveBeenCalled();
  });

  it('Save that fails asks before closing anyway', async () => {
    const { requester } = scripted({
      '1:flush': { unsaved: [edited] },
      '1:save': { unsaved: [edited], failures: [{ name: 'Edited API', error: 'disk full' }] },
    });
    const dialogs = ui('save');
    const outcome = await prepareToClose(requester, [a], onQuit, dialogs);
    expect(outcome).toBe('cancel');
    expect(dialogs.confirmSaveFailures).toHaveBeenCalledWith(
      [{ name: 'Edited API', error: 'disk full' }],
      'quit'
    );
  });

  it('a window that does not answer the save counts as a failure', async () => {
    const { requester } = scripted({ '1:flush': { unsaved: [edited] }, '1:save': null });
    const dialogs = ui('save');
    await prepareToClose(requester, [a], onQuit, dialogs);
    expect(dialogs.confirmSaveFailures).toHaveBeenCalledWith(
      [expect.objectContaining({ error: 'did not finish saving in time' })],
      'quit'
    );
  });
});

describe('installQuitGuard', () => {
  beforeEach(() => {
    __resetQuitGuardForTests();
    electron.appListeners.clear();
    electron.updaterListeners.clear();
    electron.ipcHandlers.clear();
    electron.windows = [];
    electron.quit.mockClear();
  });

  function beforeQuit(): { preventDefault: ReturnType<typeof vi.fn> } {
    const event = { preventDefault: vi.fn() };
    electron.appListeners.get('before-quit')?.(event);
    return event;
  }

  it('holds the quit for the handshake, then quits once', async () => {
    installQuitGuard(ui('save'));
    const event = beforeQuit();
    expect(event.preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => expect(electron.quit).toHaveBeenCalledTimes(1));
    // The second quit passes straight through.
    expect(beforeQuit().preventDefault).not.toHaveBeenCalled();
  });

  it('asks the user about unsaved collections before quitting', async () => {
    const dialogs = ui('cancel');
    installQuitGuard(dialogs);
    const target = contents(7);
    electron.windows = [{ isDestroyed: () => false, webContents: target }];
    await electron.ipcHandlers.get('quit:ready')?.({ sender: target });

    beforeQuit();
    await vi.waitFor(() => expect(target.send).toHaveBeenCalledTimes(1));
    const { requestId } = lastRequest(target);
    await electron.ipcHandlers.get('quit:reply')?.(
      { sender: target },
      { requestId, ok: true, unsaved: [edited] }
    );

    await vi.waitFor(() => expect(dialogs.promptUnsaved).toHaveBeenCalledWith([edited], 'quit'));
    await Promise.resolve();
    expect(electron.quit).not.toHaveBeenCalled();
  });

  it('an update install only flushes: no dialog holds it', async () => {
    const dialogs = ui('cancel');
    installQuitGuard(dialogs);
    const target = contents(8);
    electron.windows = [{ isDestroyed: () => false, webContents: target }];
    await electron.ipcHandlers.get('quit:ready')?.({ sender: target });

    electron.updaterListeners.get('before-quit-for-update')?.();
    beforeQuit();
    await vi.waitFor(() => expect(target.send).toHaveBeenCalledTimes(1));
    const { requestId } = lastRequest(target);
    await electron.ipcHandlers.get('quit:reply')?.(
      { sender: target },
      { requestId, ok: true, unsaved: [edited] }
    );

    await vi.waitFor(() => expect(electron.quit).toHaveBeenCalledTimes(1));
    expect(dialogs.promptUnsaved).not.toHaveBeenCalled();
  });

  it('rejects a malformed reply', async () => {
    installQuitGuard(ui('save'));
    await expect(
      electron.ipcHandlers.get('quit:reply')?.({ sender: contents(1) }, { requestId: 'r', ok: 1 })
    ).rejects.toThrow();
  });
});
