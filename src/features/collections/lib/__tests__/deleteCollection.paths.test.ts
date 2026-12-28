import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ forget: vi.fn(async (_id: string) => undefined) }));
vi.mock('@/features/sync/forgetDeletedCollection', () => ({
  forgetDeletedCollectionSync: (id: string) => h.forget(id),
}));

import { brokerSecretHandleId } from '@/lib/shared/broker-secrets';
import { type ArazzoStoredDocument, useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import type { Collection, RequestTab } from '@/types';
import {
  collectItemIds,
  deleteCollectionWithCleanup,
  describeCollectionDeletion,
} from '../deleteCollection';

const request = {
  id: 'r',
  name: 'Saved',
  type: 'http',
  method: 'GET',
  url: 'https://example.com',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};
const collection = {
  id: 'c',
  name: 'Team',
  items: [
    {
      id: 'f',
      name: 'Folder',
      type: 'folder',
      items: [
        { id: 'i1', name: 'One', type: 'request', request },
        { id: 'i2', name: 'Two', type: 'request', request },
      ],
    },
  ],
} as unknown as Collection;

beforeEach(() => {
  h.forget.mockReset();
  h.forget.mockResolvedValue(undefined);
  useCollectionStore.setState({ collections: [collection] });
  useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
  useWorkflowStore.setState({ workflows: [] });
  useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
  useRequestStore.setState({ tabs: [], closedTabs: [] });
});

afterEach(() => {
  delete (window as { electron?: unknown }).electron;
});

describe('collectItemIds', () => {
  it('collects nested ids', () => {
    expect([...collectItemIds(collection.items)]).toEqual(['f', 'i1', 'i2']);
  });
});

describe('describeCollectionDeletion', () => {
  it('has a generic text for an unknown collection', () => {
    expect(describeCollectionDeletion('nope')).toBe("You can't undo this.");
  });

  it('pluralises requests, workflows and environments', () => {
    useWorkflowStore.setState({
      workflows: [
        { id: 'w1', collectionId: 'c' },
        { id: 'w2', collectionId: 'c' },
      ] as never,
    });
    useEnvironmentStore.setState({
      environments: [{ id: 'e', name: 'E', collectionId: 'c', variables: [] }],
    });
    expect(describeCollectionDeletion('c')).toBe(
      '"Team" will be deleted with its 2 requests, 2 linked workflows and 1 environment. Open tabs stay open as unsaved copies.'
    );
  });

  it('names environments alone when there are no workflows', () => {
    useEnvironmentStore.setState({
      environments: [
        { id: 'e1', name: 'E', collectionId: 'c', variables: [] },
        { id: 'e2', name: 'F', collectionId: 'c', variables: [] },
      ],
    });
    expect(describeCollectionDeletion('c')).toContain('with its 2 requests and 2 environments.');
  });
});

describe('deleteCollectionWithCleanup failures', () => {
  it('reports an unknown collection', async () => {
    expect(await deleteCollectionWithCleanup('nope')).toEqual({
      success: false,
      error: 'Collection not found',
    });
  });

  describe('file-backed', () => {
    beforeEach(() => {
      useFileCollectionStore.getState().registerFileCollection('c', '/tmp/c');
    });

    it('needs the desktop bridge', async () => {
      expect(await deleteCollectionWithCleanup('c')).toEqual({
        success: false,
        error: 'Desktop collection bridge unavailable',
      });
      expect(useCollectionStore.getState().collections).toHaveLength(1);
    });

    it.each([
      [{ success: false, error: 'busy' }, 'busy'],
      [{ success: false }, 'Failed to stop file watcher'],
    ])('keeps the collection when the watcher does not stop (%j)', async (answer, error) => {
      window.electron = {
        collections: { unwatchDirectory: vi.fn().mockResolvedValue(answer) },
      } as unknown as typeof window.electron;
      expect(await deleteCollectionWithCleanup('c')).toEqual({ success: false, error });
      expect(useCollectionStore.getState().collections).toHaveLength(1);
    });

    it.each([
      [new Error('ipc gone'), 'ipc gone'],
      ['raw', 'raw'],
    ])('reports a thrown unwatch (%s)', async (thrown, error) => {
      window.electron = {
        collections: { unwatchDirectory: vi.fn().mockRejectedValue(thrown) },
      } as unknown as typeof window.electron;
      expect(await deleteCollectionWithCleanup('c')).toEqual({ success: false, error });
    });
  });
});

describe('deleteCollectionWithCleanup bucket sync', () => {
  it('forgets the bucket binding at once for a non-undoable delete', async () => {
    await deleteCollectionWithCleanup('c');
    expect(h.forget).toHaveBeenCalledWith('c');
  });

  it('warns (without details) when the unbind fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.forget.mockRejectedValueOnce(new TypeError('secret detail'));
    await deleteCollectionWithCleanup('c');
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith('[sync] could not unbind a deleted collection (TypeError)')
    );
    h.forget.mockRejectedValueOnce('opaque');
    useCollectionStore.setState({ collections: [collection] });
    await deleteCollectionWithCleanup('c');
    await vi.waitFor(() =>
      expect(warn).toHaveBeenLastCalledWith(
        '[sync] could not unbind a deleted collection (unknown)'
      )
    );
    warn.mockRestore();
  });

  it('waits for finalize on an undoable delete, and settles only once', async () => {
    const result = await deleteCollectionWithCleanup('c', { undoable: true });
    expect(h.forget).not.toHaveBeenCalled();
    result.undo?.finalize();
    result.undo?.finalize();
    result.undo?.restore();
    expect(h.forget).toHaveBeenCalledTimes(1);
    expect(useCollectionStore.getState().collections).toEqual([]);
  });

  it('restore is one-shot and never re-links a tab linked elsewhere meanwhile', async () => {
    useRequestStore.setState({
      tabs: [{ id: 't', request, savedRequestId: 'i1', isDirty: false } as unknown as RequestTab],
      closedTabs: [],
    });
    const result = await deleteCollectionWithCleanup('c', { undoable: true });
    useRequestStore.setState((s) => ({
      tabs: s.tabs.map((tab) => ({ ...tab, savedRequestId: 'elsewhere' })),
    }));
    result.undo?.restore();
    result.undo?.restore();
    expect(useCollectionStore.getState().collections).toHaveLength(1);
    expect(useRequestStore.getState().tabs[0]?.savedRequestId).toBe('elsewhere');
    expect(h.forget).not.toHaveBeenCalled();
  });

  it('restore keeps an environment selection the user made meanwhile', async () => {
    useEnvironmentStore.setState({
      environments: [
        { id: 'own', name: 'Own', collectionId: 'c', variables: [] },
        { id: 'global', name: 'Global', variables: [] },
      ],
      activeEnvironmentId: 'own',
    });
    const result = await deleteCollectionWithCleanup('c', { undoable: true });
    useEnvironmentStore.getState().setActiveEnvironment('global');
    result.undo?.restore();
    expect(useEnvironmentStore.getState().activeEnvironmentId).toBe('global');
  });
});

describe('imported Arazzo files of a deleted collection', () => {
  const file = (id: string, collectionId: string): ArazzoStoredDocument => ({
    id,
    collectionId,
    fileName: `${id}.yaml`,
    document: { arazzo: '1.0.1' } as unknown as ArazzoStoredDocument['document'],
    sources: {} as ArazzoStoredDocument['sources'],
    brokerLogins: { 'events.kafka': { username: 'u', mechanism: 'PLAIN', hasPassword: true } },
    createdAt: 1,
    updatedAt: 1,
  });
  const own = file('own', 'c');
  const other = file('other', 'c2');
  const ids = () => useArazzoWorkflowStore.getState().documents.map((d) => d.id);
  const ownSecrets = ['password', 'tls-passphrase'].map((kind) =>
    brokerSecretHandleId(`arazzo:own:events.kafka:${kind}`)
  );
  const deleteSecret = vi.fn(async (_id: string) => ({ ok: true }));
  const deletedSecrets = () => deleteSecret.mock.calls.map(([id]) => id).sort();

  beforeEach(() => {
    deleteSecret.mockClear();
    useArazzoWorkflowStore.setState({ documents: [own, other] });
    window.electron = {
      secrets: { delete: deleteSecret },
      collections: { unwatchDirectory: async () => ({ success: true }) },
    } as unknown as typeof window.electron;
  });
  afterEach(() => useArazzoWorkflowStore.setState({ documents: [] }));

  it('names them in the question', () => {
    expect(describeCollectionDeletion('c')).toContain('2 requests and 1 imported workflow file.');
  });

  it('deletes them with their stored broker secrets, and no other collection’s', async () => {
    await deleteCollectionWithCleanup('c');
    expect(ids()).toEqual(['other']);
    await vi.waitFor(() => expect(deletedSecrets()).toEqual([...ownSecrets].sort()));
  });

  it('deletes them with a file-backed collection', async () => {
    useFileCollectionStore.getState().registerFileCollection('c', '/tmp/c');
    await deleteCollectionWithCleanup('c', { undoable: true });
    expect(ids()).toEqual(['other']);
    await vi.waitFor(() => expect(deletedSecrets()).toEqual([...ownSecrets].sort()));
  });

  it('undo brings them back with their logins and secrets', async () => {
    const { undo } = await deleteCollectionWithCleanup('c', { undoable: true });
    expect(ids()).toEqual(['other']);
    undo?.restore();
    undo?.finalize();
    expect(useArazzoWorkflowStore.getState().documents).toEqual([other, own]);
    expect(deleteSecret).not.toHaveBeenCalled();
  });

  it('drops the secrets once the undo window closes', async () => {
    const { undo } = await deleteCollectionWithCleanup('c', { undoable: true });
    expect(deleteSecret).not.toHaveBeenCalled();
    undo?.finalize();
    await vi.waitFor(() => expect(deletedSecrets()).toEqual([...ownSecrets].sort()));
  });
});
