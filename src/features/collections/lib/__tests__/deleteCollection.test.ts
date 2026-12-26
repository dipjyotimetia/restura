import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionRunStore } from '@/store/useCollectionRunStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import type { Collection, Environment, HttpRequest, RequestTab } from '@/types';
import { deleteCollectionWithCleanup, describeCollectionDeletion } from '../deleteCollection';

const request: HttpRequest = {
  id: 'request',
  name: 'Saved',
  type: 'http',
  method: 'GET',
  url: 'https://example.com',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};
const collection: Collection = {
  id: 'collection',
  name: 'Collection',
  items: [{ id: 'item', name: 'Saved', type: 'request', request }],
};

describe('deleteCollectionWithCleanup', () => {
  beforeEach(() => {
    useCollectionStore.setState({ collections: [collection] });
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    useFileCollectionStore.getState().registerFileCollection('collection', '/tmp/collection');
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab',
          request,
          savedRequestId: 'item',
          isDirty: false,
        } as RequestTab,
      ],
      activeTabId: 'tab',
    });
    useWorkflowStore.setState({
      workflows: [
        {
          id: 'workflow',
          collectionId: 'collection',
          document: {
            document: { dsl: '1.0.3', namespace: 'restura', name: 'workflow', version: '1.0.0' },
            do: [{ initialize: { wait: { milliseconds: 0 } } }],
          },
          bindings: { version: 1, tasks: {} },
          layout: { version: 1, nodes: {} },
          createdAt: 1,
          updatedAt: 1,
        },
      ] as never,
    });
    useCollectionRunStore.setState({
      runs: [
        {
          id: 'run',
          collectionId: 'collection',
          collectionName: 'Collection',
          scopeName: 'Collection',
          startedAt: 1,
          durationMs: 1,
          iterations: 1,
          dataRows: 0,
          outcome: 'completed',
          requests: [],
          summary: { total: 0, passed: 0, failed: 0, skipped: 0 },
        },
      ],
    });
  });

  it('unwatches, deletes workflows, detaches tabs, and retains run history', async () => {
    const unwatchDirectory = vi.fn().mockResolvedValue({ success: true });
    window.electron = { collections: { unwatchDirectory } } as unknown as typeof window.electron;

    await expect(deleteCollectionWithCleanup('collection')).resolves.toEqual({ success: true });

    expect(unwatchDirectory).toHaveBeenCalledWith('/tmp/collection');
    expect(useCollectionStore.getState().collections).toEqual([]);
    expect(useFileCollectionStore.getState().fileCollections).toEqual({});
    expect(useWorkflowStore.getState().workflows).toEqual([]);
    expect(useRequestStore.getState().tabs[0]).toMatchObject({ isDirty: true });
    expect(useRequestStore.getState().tabs[0]).not.toHaveProperty('savedRequestId');
    expect(useCollectionRunStore.getState().runs).toHaveLength(1);
  });
});

describe('describeCollectionDeletion', () => {
  beforeEach(() => {
    useCollectionStore.setState({ collections: [collection] });
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    useWorkflowStore.setState({
      workflows: [{ id: 'w', collectionId: 'collection' }] as never,
    });
  });

  it('names the collection, counts requests and linked workflows', () => {
    expect(describeCollectionDeletion('collection')).toBe(
      '"Collection" will be deleted with its 1 request and 1 linked workflow. Open tabs stay open as unsaved copies.'
    );
  });

  it('says the collection-scoped environments are deleted too', () => {
    useEnvironmentStore.setState({
      environments: [
        { id: 'e1', name: 'Base', collectionId: 'collection', variables: [] },
        { id: 'e2', name: 'Dev', collectionId: 'collection', parentId: 'e1', variables: [] },
        { id: 'e3', name: 'Global', variables: [] },
      ],
    });
    expect(describeCollectionDeletion('collection')).toMatchInlineSnapshot(
      `""Collection" will be deleted with its 1 request, 1 linked workflow and 2 environments. Open tabs stay open as unsaved copies."`
    );
    useEnvironmentStore.setState({ environments: [] });
  });

  it('states that files on disk are kept for a file-backed collection', () => {
    useFileCollectionStore.getState().registerFileCollection('collection', '/tmp/collection');
    expect(describeCollectionDeletion('collection')).toContain(
      'The files in /tmp/collection stay on disk'
    );
  });
});

describe('deleteCollectionWithCleanup undo', () => {
  beforeEach(() => {
    useCollectionStore.setState({ collections: [collection] });
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    useWorkflowStore.setState({
      workflows: [
        {
          id: 'w',
          collectionId: 'collection',
          document: {
            document: { dsl: '1.0.3', namespace: 'restura', name: 'workflow', version: '1.0.0' },
            do: [{ initialize: { wait: { milliseconds: 0 } } }],
          },
          bindings: { version: 1, tasks: {} },
          layout: { version: 1, nodes: {} },
          createdAt: 1,
          updatedAt: 1,
        },
      ] as never,
    });
  });

  it('restores the collection and its workflows', async () => {
    const result = await deleteCollectionWithCleanup('collection', { undoable: true });
    expect(result.success).toBe(true);
    expect(useCollectionStore.getState().collections).toEqual([]);
    expect(useWorkflowStore.getState().workflows).toEqual([]);
    result.undo?.restore();
    expect(useCollectionStore.getState().collections.map((c) => c.id)).toEqual(['collection']);
    expect(useWorkflowStore.getState().workflows.map((w) => w.id)).toEqual(['w']);
  });

  it('re-links open and closed tabs on undo', async () => {
    const edited = { ...request, url: 'https://edited.example.com' };
    useRequestStore.setState({
      tabs: [
        { id: 'open', request, savedRequestId: 'item', isDirty: false } as RequestTab,
        { id: 'edited', request, savedRequestId: 'item', isDirty: false } as RequestTab,
      ],
      closedTabs: [{ id: 'closed', request, savedRequestId: 'item', isDirty: false } as RequestTab],
      activeTabId: 'open',
    });
    const result = await deleteCollectionWithCleanup('collection', { undoable: true });
    expect(useRequestStore.getState().tabs[0]?.savedRequestId).toBeUndefined();
    // Edit one tab during the undo window: it must stay dirty after re-linking.
    useRequestStore.setState((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === 'edited' ? { ...tab, request: edited } : tab)),
    }));
    result.undo?.restore();
    const { tabs, closedTabs } = useRequestStore.getState();
    expect(tabs.map((tab) => [tab.id, tab.savedRequestId, tab.isDirty])).toEqual([
      ['open', 'item', false],
      ['edited', 'item', true],
    ]);
    expect(closedTabs[0]).toMatchObject({ id: 'closed', savedRequestId: 'item', isDirty: false });
  });

  it('keeps asking before a save over a newer saved version after undo', async () => {
    const changed = { savedRequestId: 'item', isDirty: true, savedItemChanged: true };
    useRequestStore.setState({
      tabs: [{ id: 'open', request, ...changed } as RequestTab],
      closedTabs: [{ id: 'closed', request, ...changed } as RequestTab],
      activeTabId: 'open',
    });
    const result = await deleteCollectionWithCleanup('collection', { undoable: true });
    result.undo?.restore();
    const { tabs, closedTabs } = useRequestStore.getState();
    expect(tabs[0]).toMatchObject(changed);
    expect(closedTabs[0]).toMatchObject(changed);
  });

  it('offers no undo for a file-backed collection', async () => {
    useFileCollectionStore.getState().registerFileCollection('collection', '/tmp/collection');
    window.electron = {
      collections: { unwatchDirectory: vi.fn().mockResolvedValue({ success: true }) },
    } as unknown as typeof window.electron;
    const result = await deleteCollectionWithCleanup('collection', { undoable: true });
    expect(result.success).toBe(true);
    expect(result.undo).toBeUndefined();
  });
});

describe('deleteCollectionWithCleanup — collection-scoped environments', () => {
  const env = (id: string, extra: Partial<Environment> = {}): Environment => ({
    id,
    name: id,
    variables: [],
    ...extra,
  });

  beforeEach(() => {
    useCollectionStore.setState({ collections: [collection] });
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    useWorkflowStore.setState({ workflows: [] });
    useEnvironmentStore.setState({
      environments: [
        env('base', { collectionId: 'collection' }),
        env('child', { collectionId: 'collection', parentId: 'base' }),
        env('other', { collectionId: 'other-collection' }),
        env('global'),
      ],
      activeEnvironmentId: 'child',
    });
  });

  it('deletes the environments the collection owns and clears an active one', async () => {
    await deleteCollectionWithCleanup('collection');
    const { environments, activeEnvironmentId } = useEnvironmentStore.getState();
    expect({ ids: environments.map((e) => e.id), activeEnvironmentId }).toMatchInlineSnapshot(`
      {
        "activeEnvironmentId": null,
        "ids": [
          "other",
          "global",
        ],
      }
    `);
  });

  it('undo brings the environments and the active selection back', async () => {
    const result = await deleteCollectionWithCleanup('collection', { undoable: true });
    result.undo?.restore();
    const { environments, activeEnvironmentId } = useEnvironmentStore.getState();
    expect({ ids: environments.map((e) => e.id), activeEnvironmentId }).toMatchInlineSnapshot(`
      {
        "activeEnvironmentId": "child",
        "ids": [
          "other",
          "global",
          "base",
          "child",
        ],
      }
    `);
  });
});
