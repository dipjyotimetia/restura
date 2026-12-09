import { describe, expect, it, vi } from 'vitest';
import { raiseReloadConflict } from '../fileReloadGuard';
import { beginGitOp, endGitOp } from '../lib/gitOpMarker';

const info = {
  collectionId: 'c1',
  directoryPath: '/d',
  syncState: 'modified' as const,
  lastSynced: 0,
  isWatching: true,
};

describe('raiseReloadConflict', () => {
  it('is git-origin while a git op runs on the folder, external otherwise', () => {
    const sink = { addConflict: vi.fn(), updateSyncState: vi.fn() };
    beginGitOp('/d');
    try {
      raiseReloadConflict(sink, info, '/d');
    } finally {
      endGitOp('/d', 0);
    }
    expect(sink.addConflict.mock.calls.at(-1)?.[0]).toMatchObject({ origin: 'git' });
    raiseReloadConflict(sink, info, '/d');
    expect(sink.addConflict.mock.calls.at(-1)?.[0]).not.toHaveProperty('origin');
  });
});
