// RS-05: the workflow, cookies, ai-chat, eval-runs, arena and file-collection
// stores persist through createPersistedStore. For each one, a blob written at
// the current version must hydrate exactly as before, and an older or garbage
// blob must neither crash hydration nor leak malformed data into the store.
// The dexie adapter is mocked to a noop by tests/setup.ts; each case swaps in an
// in-memory storage and drives the real zustand rehydrate path.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersistStorage, StorageValue } from 'zustand/middleware';
import { useAiChatStore } from '@/features/ai/store';
import { useArenaStore } from '@/features/ai-lab/store/useArenaStore';
import { useEvalRunStore } from '@/features/ai-lab/store/useEvalRunStore';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';

type Hydratable = {
  persist: {
    getOptions: () => { version?: number; name?: string };
    setOptions: (o: { storage: PersistStorage<unknown> }) => void;
    rehydrate: () => Promise<void> | void;
  };
  setState: (s: unknown, replace?: boolean) => void;
  getInitialState: () => unknown;
};

async function hydrateWith(store: unknown, blob: unknown): Promise<void> {
  const s = store as Hydratable;
  const storage: PersistStorage<unknown> = {
    getItem: async () => blob as StorageValue<unknown>,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  };
  s.setState(s.getInitialState(), true);
  s.persist.setOptions({ storage });
  await s.persist.rehydrate();
}

const versionOf = (store: unknown) => (store as Hydratable).persist.getOptions().version;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('workflow store (v4)', () => {
  const stateOf = () => useWorkflowStore.getState();

  it('hydrates a current-version blob and drops incomplete records', async () => {
    const good = useWorkflowStore.getState().createNewWorkflow('Keep me', 'c1');
    await hydrateWith(useWorkflowStore, {
      version: 4,
      state: { workflows: [good, { id: 'half', collectionId: 'c1' }, 42] },
    });
    expect(stateOf().workflows.map((w) => w.id)).toEqual([good.id]);
    expect(typeof stateOf().addWorkflow).toBe('function');
  });

  it('survives an older-version blob holding legacy graphs', async () => {
    await hydrateWith(useWorkflowStore, {
      version: 2,
      state: { workflows: [{ id: 'old', collectionId: 'c1', nodes: [], edges: [] }] },
    });
    expect(stateOf().workflows).toEqual([]);
  });

  it.each([null, 'garbage', { version: 4, state: 'garbage' }, { version: 4, state: null }])(
    'survives a garbage blob %#',
    async (blob) => {
      await hydrateWith(useWorkflowStore, blob);
      expect(stateOf().workflows).toEqual([]);
    }
  );

  it('keeps version 4', () => expect(versionOf(useWorkflowStore)).toBe(4));
});

describe('cookie store (v3)', () => {
  const cookie = {
    id: 'k1',
    key: 'sid',
    value: 'abc',
    domain: 'example.com',
    path: '/',
    expires: new Date(Date.now() + 86_400_000).toISOString(),
    secure: true,
    httpOnly: true,
  };

  it('hydrates a current-version blob', async () => {
    await hydrateWith(useCookieStore, { version: 3, state: { cookies: [cookie] } });
    expect(useCookieStore.getState().cookies).toEqual([cookie]);
  });

  // Web (this test env) never persists cookies: an older blob's jar is dropped
  // by the v2 -> v3 step rather than quarantined (useCookieStore.test.ts covers desktop).
  it.each([1, 2])('migrates a v%i blob on web by dropping the stored jar', async (version) => {
    await hydrateWith(useCookieStore, { version, state: { cookies: [cookie] } });
    expect(useCookieStore.getState().cookies).toEqual([]);
  });

  it('purges expired cookies on hydrate', async () => {
    const expired = { ...cookie, id: 'k2', expires: new Date(Date.now() - 1000).toISOString() };
    await hydrateWith(useCookieStore, { version: 3, state: { cookies: [cookie, expired] } });
    expect(useCookieStore.getState().cookies.map((c) => c.id)).toEqual(['k1']);
  });

  it.each([null, 'garbage', { version: 3, state: 'garbage' }])(
    'survives a garbage blob %#',
    async (blob) => {
      await hydrateWith(useCookieStore, blob);
      expect(useCookieStore.getState().cookies).toEqual([]);
    }
  );
});

describe('ai-chat store (v1)', () => {
  const conv = {
    id: 'a',
    title: 'a',
    createdAt: 1,
    updatedAt: 2,
    messages: [{ id: 'm', role: 'user', text: 'hi', status: 'done', createdAt: 1 }],
  };

  it('hydrates a current-version blob', async () => {
    await hydrateWith(useAiChatStore, {
      version: 1,
      state: { conversations: { a: conv }, activeConversationId: 'a', panelWidth: 500 },
    });
    const s = useAiChatStore.getState();
    expect(Object.keys(s.conversations)).toEqual(['a']);
    expect(s.panelWidth).toBe(500);
  });

  it('adopts a pre-framework (v0) blob unchanged', async () => {
    await hydrateWith(useAiChatStore, { version: 0, state: { conversations: { a: conv } } });
    expect(Object.keys(useAiChatStore.getState().conversations)).toEqual(['a']);
  });

  it.each([null, 'garbage', { version: 1, state: 'garbage' }])(
    'survives a garbage blob %#',
    async (blob) => {
      await hydrateWith(useAiChatStore, blob);
      expect(useAiChatStore.getState().conversations).toEqual({});
    }
  );
});

describe('eval-runs store (v1)', () => {
  const run = {
    id: 'r1',
    evalConfigId: 'e',
    configName: 'n',
    startedAt: 1,
    status: 'done',
    cells: [],
    totalCells: 0,
  };

  it('hydrates a current-version blob', async () => {
    await hydrateWith(useEvalRunStore, { version: 1, state: { runs: { r1: run } } });
    expect(Object.keys(useEvalRunStore.getState().runs)).toEqual(['r1']);
  });

  it('adopts a v0 blob and marks an interrupted run cancelled', async () => {
    await hydrateWith(useEvalRunStore, {
      version: 0,
      state: { runs: { r1: { ...run, status: 'running' } } },
    });
    const r = useEvalRunStore.getState().runs.r1;
    expect(r?.status).toBe('cancelled');
    expect(r?.interrupted).toBe(true);
  });

  it.each([null, 'garbage', { version: 1, state: 'garbage' }])(
    'survives a garbage blob %#',
    async (blob) => {
      await hydrateWith(useEvalRunStore, blob);
      expect(useEvalRunStore.getState().runs).toEqual({});
    }
  );
});

describe('arena store (v1)', () => {
  const run = {
    id: 'a1',
    datasetId: 'd',
    datasetName: 'd',
    modelKeys: ['a', 'b'],
    modelLabels: {},
    matches: [],
    startedAt: 1,
    status: 'done',
  };

  it('hydrates a current-version blob', async () => {
    await hydrateWith(useArenaStore, { version: 1, state: { runs: { a1: run } } });
    expect(Object.keys(useArenaStore.getState().runs)).toEqual(['a1']);
  });

  it('adopts a v0 blob', async () => {
    await hydrateWith(useArenaStore, { version: 0, state: { runs: { a1: run } } });
    expect(Object.keys(useArenaStore.getState().runs)).toEqual(['a1']);
  });

  it.each([null, 'garbage', { version: 1, state: 'garbage' }])(
    'survives a garbage blob %#',
    async (blob) => {
      await hydrateWith(useArenaStore, blob);
      expect(useArenaStore.getState().runs).toEqual({});
    }
  );
});

describe('file-collection store (v1)', () => {
  it('hydrates a current-version blob', async () => {
    await hydrateWith(useFileCollectionStore, {
      version: 1,
      state: { fileCollections: {}, defaultDirectory: '/work' },
    });
    expect(useFileCollectionStore.getState().defaultDirectory).toBe('/work');
  });

  it('adopts a v0 blob', async () => {
    await hydrateWith(useFileCollectionStore, {
      version: 0,
      state: { fileCollections: {}, defaultDirectory: '/old' },
    });
    expect(useFileCollectionStore.getState().defaultDirectory).toBe('/old');
  });

  it.each([null, 'garbage', { version: 1, state: 'garbage' }])(
    'survives a garbage blob %#',
    async (blob) => {
      await hydrateWith(useFileCollectionStore, blob);
      expect(useFileCollectionStore.getState().defaultDirectory).toBeNull();
      expect(useFileCollectionStore.getState().fileCollections).toEqual({});
    }
  );
});
