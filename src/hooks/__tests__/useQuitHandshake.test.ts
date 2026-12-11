import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  unsaved: [] as Array<{ collectionId: string; name: string; directoryPath: string }>,
  saveFailures: [] as Array<{ collectionId: string; name: string; error: string }>,
}));

vi.mock('@/lib/shared/debouncedStorage', () => ({
  flushDebouncedStorage: vi.fn(async () => {
    mocks.calls.push('flushDebounced');
  }),
}));
vi.mock('@/lib/shared/persistence/pendingWrites', () => ({
  whenPersistWritesSettled: vi.fn(async () => {
    mocks.calls.push('persistSettled');
  }),
}));
vi.mock('@/store/lib/fileCollectionQuit', () => ({
  whenFileCollectionSavesSettled: vi.fn(async () => {
    mocks.calls.push('savesSettled');
  }),
  listUnsavedFileCollections: vi.fn(() => mocks.unsaved),
  saveUnsavedFileCollections: vi.fn(async () => {
    mocks.calls.push('save');
    return mocks.saveFailures;
  }),
  discardUnsavedFileCollections: vi.fn(() => {
    mocks.calls.push('discard');
  }),
}));

import { answerQuitRequest, useQuitHandshake } from '../useQuitHandshake';

const edited = { collectionId: 'c1', name: 'Edited API', directoryPath: '/repo/c1' };

describe('answerQuitRequest', () => {
  beforeEach(() => {
    mocks.calls.length = 0;
    mocks.unsaved = [];
    mocks.saveFailures = [];
  });

  it('flush: waits for running saves, writes pending snapshots and reports unsaved collections', async () => {
    mocks.unsaved = [edited];
    const reply = await answerQuitRequest({ requestId: 'r1', phase: 'flush' });
    expect(mocks.calls).toEqual(['savesSettled', 'flushDebounced', 'persistSettled']);
    expect(reply).toEqual({ requestId: 'r1', ok: true, unsaved: [edited] });
  });

  it('save: saves first, then persists, and reports failures', async () => {
    mocks.saveFailures = [{ collectionId: 'c1', name: 'Edited API', error: 'disk full' }];
    mocks.unsaved = [edited];
    const reply = await answerQuitRequest({ requestId: 'r2', phase: 'save' });
    expect(mocks.calls).toEqual(['save', 'flushDebounced', 'persistSettled']);
    expect(reply).toEqual({
      requestId: 'r2',
      ok: false,
      unsaved: [edited],
      failures: [{ name: 'Edited API', error: 'disk full' }],
    });
  });

  it('discard: clears the unsaved state before persisting it', async () => {
    const reply = await answerQuitRequest({ requestId: 'r3', phase: 'discard' });
    expect(mocks.calls).toEqual(['discard', 'flushDebounced', 'persistSettled']);
    expect(reply).toEqual({ requestId: 'r3', ok: true, unsaved: [] });
  });

  it('answers even when a step throws', async () => {
    const { flushDebouncedStorage } = await import('@/lib/shared/debouncedStorage');
    vi.mocked(flushDebouncedStorage).mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.unsaved = [edited];
    const reply = await answerQuitRequest({ requestId: 'r4', phase: 'flush' });
    expect(reply).toEqual({ requestId: 'r4', ok: false, unsaved: [edited] });
  });
});

describe('useQuitHandshake', () => {
  type Listener = (request: { requestId: string; phase: 'flush' }) => void;

  beforeEach(() => {
    mocks.calls.length = 0;
    mocks.unsaved = [];
    mocks.saveFailures = [];
  });

  afterEach(() => {
    delete (window as unknown as { electron?: unknown }).electron;
  });

  function installQuitBridge(reply: ReturnType<typeof vi.fn>) {
    let listener: Listener | undefined;
    const unsubscribe = vi.fn();
    const onRequest = vi.fn((cb: Listener) => {
      listener = cb;
      return unsubscribe;
    });
    (window as unknown as { electron: unknown }).electron = { quit: { onRequest, reply } };
    return {
      onRequest,
      unsubscribe,
      fire: (request: Parameters<Listener>[0]) => listener?.(request),
    };
  }

  it('does nothing on the web', () => {
    const { unmount } = renderHook(() => useQuitHandshake());
    unmount();
    expect(mocks.calls).toEqual([]);
  });

  it('answers each quit request and unsubscribes on unmount', async () => {
    const reply = vi.fn().mockResolvedValue(undefined);
    const bridge = installQuitBridge(reply);
    const { unmount } = renderHook(() => useQuitHandshake());

    bridge.fire({ requestId: 'q1', phase: 'flush' });
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith({ requestId: 'q1', ok: true, unsaved: [] })
    );

    unmount();
    expect(bridge.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('logs when the reply cannot be sent', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reply = vi.fn().mockRejectedValue(new Error('window gone'));
    const bridge = installQuitBridge(reply);
    renderHook(() => useQuitHandshake());

    bridge.fire({ requestId: 'q2', phase: 'flush' });
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith('[quit] could not send the quit reply', expect.any(Error))
    );
    error.mockRestore();
  });
});
