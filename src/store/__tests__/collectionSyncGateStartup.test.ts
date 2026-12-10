import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '../../../electron/types/electron-api';
import {
  type CollectionSyncGateState,
  startCollectionSyncGateSync,
} from '../lib/collectionSyncGate';
import {
  applyFolderSyncSetting,
  restoreFileCollectionWatchers,
  useFileCollectionStore,
} from '../useFileCollectionStore';
import { useSettingsStore } from '../useSettingsStore';

// Main's gate starts closed. Folder-sync startup must not ask main to enable
// folder sync before the renderer's first gate push has been answered, or the
// enable is refused and restore shows a spurious "Folder sync is off" error.
describe('folder-sync startup waits for the first collection-sync gate push', () => {
  const order: string[] = [];
  let answerPush: () => void;
  let stopGate: () => void;
  let setFolderSync: ReturnType<typeof vi.fn>;
  let watchDirectory: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    order.length = 0;
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { enabled: true } },
    }));
    watchDirectory = vi.fn(async () => {
      order.push('watch');
      return { success: true };
    });
    setFolderSync = vi.fn(async (_dir: string, enabled: boolean) => {
      order.push(`setFolderSync:${enabled}`);
      return { success: true };
    });
    (
      window as unknown as { electron: { collections: Partial<ElectronAPI['collections']> } }
    ).electron = {
      collections: {
        watchDirectory: watchDirectory as never,
        setFolderSync: setFolderSync as never,
        loadFromDirectory: vi.fn(async () => ({
          success: true,
          collection: { id: 'c1', name: 'C', items: [] },
        })) as never,
      },
    };
    const pushed = new Promise<void>((resolve) => {
      answerPush = resolve;
    });
    stopGate = startCollectionSyncGateSync({
      deps: {
        setGate: (state: CollectionSyncGateState) => {
          order.push(`push:${state.optIn}/${state.flag}`);
          return pushed;
        },
        waitForSettings: async () => undefined,
        waitForFlags: async () => undefined,
        readOptIn: () => true,
        readFlag: () => true,
        subscribeOptIn: () => () => undefined,
        subscribeFlags: () => () => undefined,
      },
    });
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [], defaultDirectory: null });
    useFileCollectionStore.getState().registerFileCollection('c1', '/tmp/demo');
  });

  afterEach(() => {
    stopGate();
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { enabled: false } },
    }));
    delete (window as unknown as { electron?: unknown }).electron;
  });

  it('restoreFileCollectionWatchers enables folder sync only after the push', async () => {
    const restored = restoreFileCollectionWatchers();
    await vi.waitFor(() => expect(watchDirectory).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setFolderSync).not.toHaveBeenCalled();
    answerPush();
    await restored;
    expect(order).toContain('watch');
    expect(order.filter((step) => step !== 'watch')).toEqual([
      'push:true/true',
      'setFolderSync:true',
    ]);
  });

  it('applyFolderSyncSetting waits for the push too', async () => {
    useFileCollectionStore.getState().setWatching('c1', true);
    const applied = applyFolderSyncSetting();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setFolderSync).not.toHaveBeenCalled();
    answerPush();
    await applied;
    expect(order).toEqual(['push:true/true', 'setFolderSync:true']);
  });
});
