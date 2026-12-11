import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { answerQuitRequest } from '../useQuitHandshake';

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
