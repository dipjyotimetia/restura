import { describe, expect, it, vi } from 'vitest';

const loaded = vi.hoisted(() => ({ shareLinksStore: false }));

vi.mock('@/store/useShareLinksStore', () => {
  // Importing the real store registers the `shareLinks` persisted version.
  loaded.shareLinksStore = true;
  return { useShareLinksStore: () => undefined };
});

describe('ShareLinkEntryPoints', () => {
  it('loads the share links store eagerly, so backup restore knows its version before the lazy dialog opens', async () => {
    await import('../ShareLinkEntryPoints');
    expect(loaded.shareLinksStore).toBe(true);
  });
});
