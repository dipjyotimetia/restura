import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ONBOARDING_KEY } from '@/components/shared/onboardingState';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { secureStorage } from '@/lib/shared/secure-storage';
import { buildScopedVariableResolution } from '@/lib/shared/variableScopes';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import type { CollectionItem } from '@/types';
import {
  addSampleCollection,
  loadSampleOnFirstVisit,
  SAMPLE_LOADED_KEY,
} from '../addSampleCollection';
import { buildSampleCollection, SAMPLE_COLLECTION_NAME } from '../sampleCollection';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const requests = (items: CollectionItem[]): CollectionItem[] =>
  items.flatMap((i) => (i.type === 'folder' ? requests(i.items ?? []) : [i]));

describe('buildSampleCollection', () => {
  it('builds an item for every protocol the echo server speaks', () => {
    const c = buildSampleCollection();
    expect(c.name).toBe(SAMPLE_COLLECTION_NAME);
    expect(c.items.some((i) => i.type === 'folder' && i.name === 'HTTP')).toBe(true);
    const reqs = requests(c.items).flatMap((i) => i.request ?? []);
    expect([...new Set(reqs.map((r) => r.type))].sort()).toEqual([
      'grpc',
      'http',
      'mcp',
      'socketio',
      'sse',
      'websocket',
    ]);
    const methods = new Set(reqs.flatMap((r) => (r.type === 'http' ? [r.method] : [])));
    expect([...methods].sort()).toEqual([
      'DELETE',
      'GET',
      'HEAD',
      'OPTIONS',
      'PATCH',
      'POST',
      'PUT',
    ]);
    for (const r of reqs) {
      expect(['{{echoUrl}}', ...Object.values(ECHO_URLS)]).toContain(
        'url' in r ? r.url : undefined
      );
    }
    expect(JSON.stringify(reqs)).toContain('{{greeting}}');
    expect(reqs.some((r) => r.type === 'http' && r.testScript?.includes('rs.test'))).toBe(true);
  });

  it('gives every build fresh ids', () => {
    expect(buildSampleCollection().id).not.toBe(buildSampleCollection().id);
  });
});

describe('addSampleCollection', () => {
  beforeEach(() => {
    useCollectionStore.setState({ collections: [] });
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
  });

  it('adds an environment of its own and makes it active', async () => {
    await addSampleCollection();
    const [collection] = useCollectionStore.getState().collections;
    const { environments, activeEnvironmentId } = useEnvironmentStore.getState();
    expect(environments).toHaveLength(1);
    expect(environments[0]?.collectionId).toBe(collection?.id);
    expect(activeEnvironmentId).toBe(environments[0]?.id);

    const { values, provenance } = buildScopedVariableResolution({
      baseEnvironment: environments[0]?.variables,
      collection: collection?.variables,
    });
    expect(values.echoUrl).toBe(ECHO_URLS.http);
    // A collection variable of the same name would hide the environment's.
    for (const { key } of environments[0]?.variables ?? []) {
      expect(provenance[key]).toBe('base-environment');
    }
  });

  it('keeps the environment the user has chosen', async () => {
    useEnvironmentStore.setState({
      environments: [{ id: 'mine', name: 'Mine', variables: [] }],
      activeEnvironmentId: 'mine',
    });
    await addSampleCollection();
    expect(useEnvironmentStore.getState().activeEnvironmentId).toBe('mine');

    // The toast offers the switch.
    const options = vi.mocked(toast.success).mock.lastCall?.[1];
    const action = options?.action as unknown as { onClick: () => void };
    action.onClick();
    const { environments, activeEnvironmentId } = useEnvironmentStore.getState();
    expect(activeEnvironmentId).toBe(environments[1]?.id);
  });

  it('adds the sample to the workspace', async () => {
    await addSampleCollection();
    expect(useCollectionStore.getState().collections.map((c) => c.name)).toEqual([
      SAMPLE_COLLECTION_NAME,
    ]);
  });
});

describe('loadSampleOnFirstVisit', () => {
  const names = () => useCollectionStore.getState().collections.map((c) => c.name);

  beforeEach(() => {
    platform.electron = false;
    secureStorage.remove(ONBOARDING_KEY);
    secureStorage.remove(SAMPLE_LOADED_KEY);
    useCollectionStore.setState({ collections: [] });
  });

  it('adds the sample once, and not again after it is deleted', async () => {
    await Promise.all([loadSampleOnFirstVisit(), loadSampleOnFirstVisit()]);
    expect(names()).toEqual([SAMPLE_COLLECTION_NAME]);

    useCollectionStore.setState({ collections: [] });
    await loadSampleOnFirstVisit();
    expect(names()).toEqual([]);
  });

  it('leaves existing collections alone', async () => {
    const mine = { ...buildSampleCollection(), name: 'Mine' };
    useCollectionStore.setState({ collections: [mine] });
    await loadSampleOnFirstVisit();
    expect(names()).toEqual(['Mine']);
  });

  it('does nothing for a returning user or in the desktop app', async () => {
    secureStorage.set(ONBOARDING_KEY, 'true');
    await loadSampleOnFirstVisit();
    expect(names()).toEqual([]);

    secureStorage.remove(ONBOARDING_KEY);
    platform.electron = true;
    await loadSampleOnFirstVisit();
    expect(names()).toEqual([]);
  });
});
