import { afterEach, describe, expect, it } from 'vitest';
import { useAiLabStore } from '@/features/ai-lab/store/useAiLabStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { resetWriteCoordinationForTests, rowWriteBlockReason } from '../writeCoordination';

type Persisted = {
  persist: {
    getOptions: () => {
      name?: string;
      version?: number;
      migrate?: (state: unknown, version: number) => unknown;
    };
  };
};

// Every hand-wired persist store (the stores not built by createPersistedStore).
const handWired: Array<[string, Persisted]> = [
  ['collections', useCollectionStore],
  ['history', useHistoryStore],
  ['settings', useSettingsStore],
  ['requestTabs', useRequestStore],
  ['environments', useEnvironmentStore],
  ['aiLab', useAiLabStore],
];

describe('hand-wired stores keep rows from a newer build read-only', () => {
  afterEach(() => resetWriteCoordinationForTests());

  it.each(handWired)(
    '%s returns the newer row unchanged and blocks its writes',
    async (table, store) => {
      const { name, version, migrate } = store.persist.getOptions();
      if (!migrate || !name || version === undefined) throw new Error('not a migrating store');
      const newer = { fromTheFuture: true, nested: { kept: [1, 2] } };
      const result = await migrate(newer, version + 1);
      expect(result).toBe(newer);
      expect(rowWriteBlockReason(`${table}/${name}`)).toMatch(/newer version/);
    }
  );

  // Together with the newer-row test above this pins the guard's version to
  // exactly the `persist` version: a guard below it blocks a current row, a
  // guard above it lets a newer row through.
  it.each(handWired)(
    '%s guards at exactly its persist version (a current row is not blocked)',
    async (table, store) => {
      const { name, version, migrate } = store.persist.getOptions();
      if (!migrate || !name || version === undefined) throw new Error('not a migrating store');
      await migrate({}, version);
      expect(rowWriteBlockReason(`${table}/${name}`)).toBeUndefined();
    }
  );

  it.each(handWired)('%s still migrates older rows without blocking', async (table, store) => {
    const { name, version, migrate } = store.persist.getOptions();
    if (!migrate || !name || version === undefined) throw new Error('not a migrating store');
    await migrate({}, version - 1);
    expect(rowWriteBlockReason(`${table}/${name}`)).toBeUndefined();
  });
});
