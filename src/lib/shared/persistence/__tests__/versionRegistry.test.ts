// The restore preview compares a backup's persisted versions against these.
// STATIC_STORE_VERSIONS is a literal table, so pin it to the real stores.
import { describe, expect, it } from 'vitest';
import { useAiChatStore } from '@/features/ai/store';
import { useAiLabStore } from '@/features/ai-lab/store/useAiLabStore';
import { useArenaStore } from '@/features/ai-lab/store/useArenaStore';
import { useEvalRunStore } from '@/features/ai-lab/store/useEvalRunStore';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import {
  getPersistedStoreVersions,
  type PersistedStoreVersion,
  STATIC_STORE_VERSIONS,
} from '../versionRegistry';

type Persisted = { persist: { getOptions: () => { name?: string; version?: number } } };
const optionsOf = (s: unknown) => (s as Persisted).persist.getOptions();

describe('persisted store version registry', () => {
  const staticStores: Record<string, unknown> = {
    collections: useCollectionStore,
    environments: useEnvironmentStore,
    history: useHistoryStore,
    settings: useSettingsStore,
    requestTabs: useRequestStore,
    aiLab: useAiLabStore,
  };

  it.each(Object.entries(staticStores))('static %s matches its persist options', (table, store) => {
    const expected = STATIC_STORE_VERSIONS[table as keyof typeof STATIC_STORE_VERSIONS];
    const opts = optionsOf(store);
    expect(expected).toEqual({ persistName: opts.name, version: opts.version });
  });

  it('lists every static store tested above and nothing else', () => {
    expect(Object.keys(STATIC_STORE_VERSIONS).sort()).toEqual(Object.keys(staticStores).sort());
  });

  it('picks up stores built by createPersistedStore', () => {
    const versions = getPersistedStoreVersions();
    const factory: Array<[string, unknown]> = [
      ['workflows', useWorkflowStore],
      ['cookies', useCookieStore],
      ['aiChat', useAiChatStore],
      ['evalRuns', useEvalRunStore],
      ['arenaRuns', useArenaStore],
      ['fileCollections', useFileCollectionStore],
    ];
    for (const [table, store] of factory) {
      const opts = optionsOf(store);
      const got = versions[table as keyof typeof versions] as PersistedStoreVersion | undefined;
      expect(got).toEqual({ persistName: opts.name, version: opts.version });
    }
  });
});
