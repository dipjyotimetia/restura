// Upgrade tests for the core persisted stores (architecture review, improvement 2).
//
// __fixtures__/store-upgrades/<table>/v<N>.json holds a row as a released build
// wrote it at persisted version N: `{ version, state }`, the StorageValue the Dexie
// adapter hands to zustand. Each fixture is hydrated through the store's real
// persist pipeline (migrate → merge → onRehydrateStorage) and must:
//   - land on the store's current version without being quarantined,
//   - keep the user's data (asserted per store below), and
//   - be stable: the state it persists hydrates back to the same state.
//
// When a store's version is bumped, add a fixture for the version it leaves
// behind: the coverage test fails until every released version has one.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersistStorage, StorageValue } from 'zustand/middleware';
import { useAiLabStore } from '@/features/ai-lab/store/useAiLabStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';

// Fixture rows are untyped JSON from older releases; the assertions read them loosely.
// biome-ignore lint/suspicious/noExplicitAny: walks persisted JSON of every past shape
type Loose = Record<string, any>;

const { quarantined } = vi.hoisted(() => ({ quarantined: [] as string[] }));
vi.mock('../quarantine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../quarantine')>();
  return {
    ...actual,
    quarantineState: async (key: string) => {
      quarantined.push(key);
    },
  };
});
// The AI Lab store backs up rejected records through its own helper.
vi.mock('@/features/ai-lab/store/quarantine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/ai-lab/store/quarantine')>();
  return {
    ...actual,
    quarantineInvalid: async (
      _table: string,
      storeName: string,
      _label: string,
      blob: Record<string, unknown>
    ) => {
      if (actual.hasQuarantinedData(blob)) quarantined.push(`${storeName}:${JSON.stringify(blob)}`);
    },
  };
});

type Row = StorageValue<Record<string, unknown>>;

type PersistedStore = {
  persist: {
    getOptions: () => {
      name?: string;
      version?: number;
      partialize?: (state: unknown) => unknown;
    };
    setOptions: (o: { storage: PersistStorage<unknown> }) => void;
    rehydrate: () => Promise<void> | void;
  };
  getState: () => Record<string, unknown>;
  setState: (s: unknown, replace?: boolean) => void;
  getInitialState: () => unknown;
};

const fixtureFiles = import.meta.glob<Row>('./__fixtures__/store-upgrades/*/v*.json', {
  eager: true,
  import: 'default',
});

/** table → version → row */
const fixtures = new Map<string, Map<number, Row>>();
for (const [path, row] of Object.entries(fixtureFiles)) {
  const match = /store-upgrades\/([^/]+)\/v(\d+)\.json$/.exec(path);
  if (!match?.[1] || !match[2]) throw new Error(`unexpected fixture path ${path}`);
  const byVersion = fixtures.get(match[1]) ?? new Map<number, Row>();
  byVersion.set(Number(match[2]), row);
  fixtures.set(match[1], byVersion);
}

/**
 * The first persisted version each store wrote to Dexie. Earlier versions lived
 * in localStorage and were moved out by a one-time import that no longer ships.
 */
const FIRST_DEXIE_VERSION: Record<string, number> = {
  collections: 2,
  history: 2,
  settings: 2,
  environments: 2,
  requestTabs: 2,
  aiLab: 1,
};

const stores: Record<string, unknown> = {
  collections: useCollectionStore,
  history: useHistoryStore,
  settings: useSettingsStore,
  environments: useEnvironmentStore,
  requestTabs: useRequestStore,
  aiLab: useAiLabStore,
};

const asStore = (store: unknown) => store as PersistedStore;
const currentVersion = (store: unknown) => asStore(store).persist.getOptions().version ?? 0;

/** Hydrate `store` from `row`; returns the rows the store wrote back. */
async function hydrate(store: unknown, row: Row | null): Promise<Row[]> {
  const s = asStore(store);
  const written: Row[] = [];
  const storage: PersistStorage<unknown> = {
    getItem: async () => (row ? structuredClone(row) : null) as StorageValue<unknown> | null,
    setItem: async (_name, value) => {
      written.push(JSON.parse(JSON.stringify(value)) as Row);
    },
    removeItem: async () => undefined,
  };
  s.setState(s.getInitialState(), true);
  s.persist.setOptions({ storage });
  await s.persist.rehydrate();
  // Let deferred rewrites (rewriteAfterHydrate) and side-row saves settle.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return written;
}

/** The slice the store persists for its current state. */
function persistedSlice(store: unknown): unknown {
  const s = asStore(store);
  const partialize = s.persist.getOptions().partialize ?? ((state: unknown) => state);
  return JSON.parse(JSON.stringify(partialize(s.getState())));
}

const fixtureCases = [...fixtures.entries()].flatMap(([table, byVersion]) =>
  [...byVersion.keys()].sort((a, b) => a - b).map((version) => [table, version] as const)
);

beforeEach(() => {
  quarantined.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

describe('store upgrade fixtures', () => {
  it.each(Object.keys(stores))('%s has a fixture for every released version', (table) => {
    const have = [...(fixtures.get(table)?.keys() ?? [])].sort((a, b) => a - b);
    const first = FIRST_DEXIE_VERSION[table] ?? 0;
    const want = Array.from(
      { length: currentVersion(stores[table]) - first + 1 },
      (_, i) => first + i
    );
    expect(have).toEqual(want);
  });

  it('has no fixtures for unknown stores', () => {
    expect([...fixtures.keys()].filter((t) => !(t in stores))).toEqual([]);
  });

  it.each(fixtureCases)('%s v%i hydrates without quarantine and is stable', async (table, v) => {
    const store = stores[table];
    const row = fixtures.get(table)?.get(v);
    if (!row) throw new Error('missing fixture');
    expect(row.version).toBe(v);

    const written = await hydrate(store, row);
    expect(quarantined).toEqual([]);
    for (const w of written) expect(w.version).toBe(currentVersion(store));

    // Persisting the hydrated state and loading it again changes nothing.
    const slice = persistedSlice(store);
    await hydrate(store, { version: currentVersion(store), state: slice as Row['state'] });
    expect(quarantined).toEqual([]);
    expect(persistedSlice(store)).toEqual(slice);
  });
});

/** Assertions on what each version must become, per store. */
const expectations: Record<string, (state: Record<string, unknown>, from: number) => void> = {
  collections(state, from) {
    const collections = state.collections as Array<Loose>;
    expect(collections).toHaveLength(1);
    const col = collections[0];
    expect(state.activeCollectionId).toBe('col-1');
    expect(col?.auth?.basic?.password).toEqual({ kind: 'inline', value: `v${from}-pass` });
    const folder = col?.items[0];
    expect(folder?.auth?.apiKey?.value).toEqual({ kind: 'inline', value: `v${from}-key` });
    const request = folder?.items[0]?.request;
    expect(request?.auth?.bearer?.token).toEqual({ kind: 'inline', value: `v${from}-token` });
    // Web never keeps per-request client-cert key material.
    expect(request?.settings?.clientCert?.key).toBeUndefined();
    expect(request?.settings?.clientCert?.passphrase).toBeUndefined();
    if (from >= 3) {
      // Pre-#1209 placeholder folders became native WebSocket items.
      expect(col?.items[1]).toMatchObject({ id: 'ws-1', name: 'Feed', type: 'request' });
      expect(col?.items[1]?.request?.type).toBe('websocket');
    }
  },
  history(state, from) {
    const history = state.history as Array<Loose>;
    // Entries without a request object are dropped.
    expect(history.map((h) => h.id)).toEqual(['h-1']);
    expect(state.favorites).toEqual(['h-1']);
    expect(state.pageSize).toBe(20);
    expect(history[0]?.request?.url).toBe('https://{{host}}/users/1');
    // Inline auth secrets never stay in history; the shape is a SecretValue.
    const token = history[0]?.request?.auth?.bearer?.token;
    expect(token).toMatchObject({ kind: 'inline' });
    expect(JSON.stringify(history)).not.toContain(`v${from}-token`);
  },
  settings(state, from) {
    const settings = state.settings as Loose;
    // The one-time v3 → v4 flip resets a stored vertical layout; later rows keep it.
    expect(settings.layoutOrientation).toBe(from < 4 ? 'horizontal' : 'vertical');
    expect(settings.maxHistoryItems).toBe(250);
    expect(settings.defaultTimeout).toBe(45000);
    expect(settings.theme).toBe('light');
    // Fields added since are backfilled from the defaults.
    expect(typeof settings.accent).toBe('string');
    if (from >= 3) expect(settings.autoUpdate).toMatchObject({ channel: 'beta' });
    if (from >= 4) {
      expect(settings.clientCert).toMatchObject({ format: 'pem' });
      expect(settings.clientCert.key).toBeUndefined();
      expect(settings.clientCert.passphrase).toBeUndefined();
    }
  },
  environments(state, from) {
    const environments = state.environments as Array<Loose>;
    const ids = environments.map((e) => e.id);
    if (from === 2) {
      expect(ids).toEqual(['env-1']);
      expect(state.activeEnvironmentId).toBe('env-1');
    } else {
      // The malformed environment is set aside, the rest keep their scope.
      expect(ids).toEqual(['env-1', 'env-base', 'env-sub']);
      expect(environments[2]).toMatchObject({ collectionId: 'col-1', parentId: 'env-base' });
      expect(state.activeEnvironmentId).toBe('env-sub');
    }
    expect(environments[0]?.variables[0]).toMatchObject({
      key: 'host',
      value: 'staging.example.com',
      enabled: true,
    });
  },
  requestTabs(state, from) {
    const tabs = state.tabs as Array<Loose>;
    expect(tabs.length).toBeGreaterThan(0);
    expect(tabs.some((t) => t.id === state.activeTabId)).toBe(true);
    const first = tabs[0];
    if (from === 2) {
      // Legacy per-protocol slots became one tab for the current request.
      expect(tabs).toHaveLength(1);
      expect(first?.request?.id).toBe('legacy-1');
    } else {
      expect(first?.id).toBe('tab-1');
    }
    if (from === 4) {
      expect(tabs).toHaveLength(2);
      // A dangling activeTabId falls back to the first tab.
      expect(state.activeTabId).toBe('tab-1');
      expect(first?.request?.settings?.clientCert?.key).toBeUndefined();
    }
    expect(first?.request?.auth?.bearer?.token).toEqual({
      kind: 'inline',
      value: `v${from}-token`,
    });
  },
  aiLab(state, from) {
    const providers = state.providers as Record<string, Record<string, unknown>>;
    expect(providers.local).toMatchObject({ provider: 'ollama', models: ['llama3'] });
    // Providers saved before v3 had no cost policy: they read as unknown.
    expect(providers.local?.costPolicy).toBe(from < 3 ? 'unknown' : 'local-zero');
    expect(Object.keys(state.datasets as object)).toEqual(['d1']);
    expect(state.favoriteModelKeys).toEqual(['local::llama3']);
    expect(state.agentSuites).toEqual({});
    expect(state.runReports).toEqual({});
  },
};

describe('store upgrade expectations', () => {
  it.each(fixtureCases)('%s v%i keeps the user data', async (table, v) => {
    const store = stores[table];
    const row = fixtures.get(table)?.get(v);
    const expectFor = expectations[table];
    if (!row || !expectFor) throw new Error(`no fixture or expectations for ${table}`);
    await hydrate(store, row);
    expectFor(asStore(store).getState(), v);
  });
});
