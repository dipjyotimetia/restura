import { carryGuardMarkers, stripForDuplicate } from '@shared/collections/tree-edit';
import { v4 as uuidv4 } from 'uuid';
import type { Collection, CollectionItem, HttpRequest, Request } from '@/types';
import { uniqueName } from './names';
import { readOpenApiImport } from './openapiUpdate/importedRequest';

/**
 * Factories for new collection-tree nodes created from the Sidebar UI.
 *
 * Folders and saved requests are both `CollectionItem`s discriminated by
 * `type`. The store (`useCollectionStore.addItemToCollection`) already nests
 * these arbitrarily; these helpers just mint well-formed nodes so the UI
 * never hand-rolls a partial shape. A new request defaults to a blank GET so
 * the user lands in the builder ready to type a URL — unlike `useRequestStore`'s
 * tab default, which seeds the echo URL for quick experimentation.
 */

export function makeFolderItem(name = 'New Folder'): CollectionItem {
  return { id: uuidv4(), name, type: 'folder', items: [] };
}

function blankHttpRequest(name: string): HttpRequest {
  return {
    id: uuidv4(),
    name,
    type: 'http',
    method: 'GET',
    url: '',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  };
}

export function makeRequestItem(name = 'New Request'): CollectionItem {
  return { id: uuidv4(), name, type: 'request', request: blankHttpRequest(name) };
}

/**
 * Clone a request item with fresh ids (item id and the inner request id) so
 * the duplicate is an independent saved request, not an alias of the source.
 * `siblingNames` de-conflicts the "<name> copy" name against the target level.
 */
export function duplicateRequestItem(item: CollectionItem, siblingNames: string[]): CollectionItem {
  const baseName = uniqueName(`${item.name} copy`, siblingNames);
  if (item.type !== 'request' || !item.request) {
    return { ...makeFolderItem(baseName) };
  }
  const clonedRequest = {
    ...structuredClone(item.request),
    id: uuidv4(),
    name: baseName,
  } as Request;
  const copy: CollectionItem = {
    id: uuidv4(),
    name: baseName,
    type: 'request',
    request: clonedRequest,
  };
  return carryGuardMarkers(item, copy);
}

/**
 * Deep-clone a whole collection with fresh ids at every level — the
 * collection itself, every folder/request item, every inner request, and
 * every collection- and folder-variable row — so the duplicate is fully independent of
 * the source (open tabs, runs, and file-collection registrations key off
 * these ids). The clone is mutated in place; the source is untouched.
 *
 * SecretRef handle ids are deliberately NOT re-minted: both collections
 * reference the same keychain entry, which is safe today because deleting a
 * collection never reaps handles (removeCollection just filters the array).
 * If handle reaping is ever added to the delete path, this sharing must be
 * revisited — deleting the original would silently break the duplicate's auth.
 */
export function duplicateCollection(collection: Collection, existingNames: string[]): Collection {
  // Import passthrough bags (`_oc`, `_postman`) describe the source's
  // identity / imported state; a duplicate must not inherit them — except the
  // Postman send-guard markers (#1228), which keep inheritance cut in the copy.
  const dup = stripForDuplicate(structuredClone(collection));
  dup.id = uuidv4();
  dup.name = uniqueName(`${collection.name} copy`, existingNames);
  const newIds = new Map<string, string>();
  const reId = (items: CollectionItem[]) => {
    for (const item of items) {
      stripForDuplicate(item);
      const id = uuidv4();
      newIds.set(item.id, id);
      item.id = id;
      if (item.request) item.request.id = uuidv4();
      item.variables?.forEach((v) => (v.id = uuidv4()));
      if (item.items) reId(item.items);
    }
  };
  reId(dup.items);
  dup.variables?.forEach((v) => (v.id = uuidv4()));
  for (const operation of readOpenApiImport(dup)?.operations ?? []) {
    operation.itemId = newIds.get(operation.itemId) ?? operation.itemId;
  }
  return dup;
}
