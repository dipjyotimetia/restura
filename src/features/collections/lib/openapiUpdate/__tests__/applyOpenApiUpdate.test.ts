import { internalToOC } from '@shared/opencollection/from-internal';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diskReloadUpdates } from '@/store/lib/diskReloadUpdates';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { Collection, RequestTab } from '@/types';
import { duplicateCollection } from '../../itemFactory';
import { applyOpenApiUpdate, updatableCollections } from '../applyOpenApiUpdate';
import { goneFromSpec, keepGoneRequest } from '../goneFromSpec';
import { updateFromOpenApi } from '../openapiUpdate';
import { allRequests, imported, query, requestNamed, rowsOf, spec } from './helpers';

const LIST = { summary: 'List orders' };
const v1 = spec({ 'GET /orders': LIST, 'POST /orders': { summary: 'Create order' } });
const v2 = spec({ 'GET /orders': { ...LIST, parameters: [query('page', '1')] } });

const stored = (id: string): Collection => {
  const collection = useCollectionStore.getState().getCollectionById(id);
  if (!collection) throw new Error('not in the store');
  return collection;
};
const pressUndo = () => {
  const action = vi.mocked(toast.success).mock.lastCall?.[1]?.action;
  if (!action || typeof action !== 'object' || !('onClick' in action)) throw new Error('no Undo');
  action.onClick({} as never);
};

describe('applyOpenApiUpdate', () => {
  let mine: Collection;
  beforeEach(async () => {
    vi.spyOn(toast, 'success').mockReturnValue('');
    vi.spyOn(toast, 'error').mockReturnValue('');
    vi.spyOn(toast, 'warning').mockReturnValue('');
    mine = await imported(v1);
    useCollectionStore.setState({ collections: [mine], activeCollectionId: null });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    useCollectionStore.setState({ collections: [], activeCollectionId: null });
    useRequestStore.setState({ tabs: [], closedTabs: [] });
  });

  it('updates the stored collection, and Undo brings the old one back whole', async () => {
    applyOpenApiUpdate(mine.id, await imported(v2));
    expect(rowsOf(requestNamed(stored(mine.id), 'List orders').params)).toEqual({ page: '1' });
    expect(useCollectionStore.getState().activeCollectionId).toBe(mine.id);

    pressUndo();
    expect(stored(mine.id)).toEqual(mine);
  });

  it('undoes the first update of a collection that had no copy of its spec', async () => {
    const { openapiImport: _copy, ...older } = mine;
    useCollectionStore.setState({ collections: [older] });
    applyOpenApiUpdate(mine.id, await imported(v2));
    expect(stored(mine.id).openapiImport).toBeDefined();
    pressUndo();
    expect(stored(mine.id)).toEqual(older);
  });

  it('does not undo over a later edit', async () => {
    applyOpenApiUpdate(mine.id, await imported(v2));
    useCollectionStore.getState().updateCollection(mine.id, { name: 'Renamed' });
    const edited = stored(mine.id);
    pressUndo();
    expect(stored(mine.id)).toBe(edited);
    expect(toast.error).toHaveBeenCalledWith(
      '"Renamed" was edited after the update, so it was not undone'
    );
  });

  it('brings a clean tab along and leaves the edits of a dirty one', async () => {
    const [list] = allRequests(mine.items);
    if (list?.request?.type !== 'http') throw new Error('no request');
    const tab = (id: string, isDirty: boolean) =>
      ({ id, isDirty, savedRequestId: list.id, request: list.request }) as RequestTab;
    useRequestStore.setState({ tabs: [tab('clean', false), tab('dirty', true)], closedTabs: [] });

    applyOpenApiUpdate(mine.id, await imported(v2));

    const [clean, dirty] = useRequestStore.getState().tabs;
    expect(clean?.request).toMatchObject({ params: [{ key: 'page' }] });
    expect(dirty?.request).toBe(list.request);
    expect(dirty?.savedItemChanged).toBe(true);
  });

  it('refuses when the collection is gone', async () => {
    const next = await imported(v2);
    expect(() => applyOpenApiUpdate('nope', next)).toThrow('not there any more');
  });

  it('finds the collection by the title of its spec after a rename, or by its name', async () => {
    const next = await imported(v2);
    const other = { id: 'o', name: 'Other', items: [] };
    const sameName = { id: 's', name: 'Shop', items: [] };
    const renamed = { ...mine, name: 'My shop' };
    expect(updatableCollections([renamed, other, sameName], next)).toEqual([renamed, sameName]);
    expect(updatableCollections([sameName], { id: 'p', name: 'Shop', items: [] })).toEqual([]);
  });

  it('marks the request of a dropped operation until the user takes the mark off', async () => {
    applyOpenApiUpdate(mine.id, await imported(v2));
    const [, create] = allRequests(stored(mine.id).items);
    expect(goneFromSpec(stored(mine.id))).toEqual(new Set([create?.id]));
    expect(goneFromSpec({ id: 'x', name: 'x', items: [] }).size).toBe(0);

    keepGoneRequest(mine.id, create?.id ?? '');
    expect(goneFromSpec(stored(mine.id)).size).toBe(0);
    expect(allRequests(stored(mine.id).items)).toHaveLength(2);
  });

  it('lets a duplicated collection be updated by itself', async () => {
    const copy = duplicateCollection(mine, ['Shop']);
    const ids = allRequests(copy.items).map(({ id }) => id);
    expect(copy.openapiImport?.operations.map(({ itemId }) => itemId)).toEqual(ids);
    expect(updateFromOpenApi(copy, await imported(v1)).isCurrent).toBe(true);
  });

  it('keeps the copy out of files, and through a reload from one', () => {
    const file = internalToOC(mine);
    expect(JSON.stringify(file)).not.toContain('openapiImport');
    const fromDisk = { ...ocToInternal(file), id: mine.id };
    useCollectionStore.getState().updateCollection(mine.id, diskReloadUpdates(fromDisk));
    expect(stored(mine.id).openapiImport).toBe(mine.openapiImport);
  });
});
