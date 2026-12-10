import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '../../../electron/types/electron-api';
import { restoreFileCollectionWatchers, useFileCollectionStore } from '../useFileCollectionStore';
import { useSettingsStore } from '../useSettingsStore';

// Settings can hydrate after the file-collection store. Folder sync must not
// be decided from the default (off) settings: wait for settings hydration.
describe('startWatching waits for settings hydration before deciding folder sync', () => {
  let hydrated = false;
  const listeners: Array<() => void> = [];
  let setFolderSync: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    hydrated = false;
    listeners.length = 0;
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockImplementation(() => hydrated);
    vi.spyOn(useSettingsStore.persist, 'onFinishHydration').mockImplementation((fn) => {
      listeners.push(fn as () => void);
      return () => {
        const index = listeners.indexOf(fn as () => void);
        if (index >= 0) listeners.splice(index, 1);
      };
    });
    // Not hydrated yet: the in-memory default is "folder sync off".
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { enabled: false } },
    }));
    setFolderSync = vi.fn(async () => ({ success: true }));
    (
      window as unknown as { electron: { collections: Partial<ElectronAPI['collections']> } }
    ).electron = {
      collections: {
        watchDirectory: vi.fn(async () => ({ success: true })) as never,
        setFolderSync: setFolderSync as never,
        loadFromDirectory: vi.fn(async () => ({
          success: true,
          collection: { id: 'c1', name: 'C', items: [] },
        })) as never,
      },
    };
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [], defaultDirectory: null });
    useFileCollectionStore.getState().registerFileCollection('c1', '/tmp/demo');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { enabled: false } },
    }));
    delete (window as unknown as { electron?: unknown }).electron;
  });

  it('enables folder sync once settings hydrate with the opt-in on', async () => {
    const restored = restoreFileCollectionWatchers();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setFolderSync).not.toHaveBeenCalled();
    // Settings hydrate now, with the user's opt-in.
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { enabled: true } },
    }));
    hydrated = true;
    for (const fn of [...listeners]) fn();
    await restored;
    expect(setFolderSync).toHaveBeenCalledWith('/tmp/demo', true, true);
  });
});
