/**
 * Collection tree edits with passthrough-bag staleness owned in one place.
 *
 * Callers state WHAT changed (add / update / remove / move / root edit /
 * duplicate); this module applies the edit and decides which cached import
 * bags (`_oc`, `_postman` — see `PASSTHROUGH_BAG_KEYS`) go stale:
 *
 *  - `_oc` is the verbatim imported node; once a descendant changes the cached
 *    subtree is stale and re-export must rebuild it from the live model. A
 *    request on the edit path loses its bag; a folder keeps a metadata-only
 *    stale bag (description, docs, request defaults the model cannot hold) so
 *    the exporter rebuilds it without dropping them (`opencollection/stale-bag`).
 *  - The Postman send-guard markers (`_postman.noauth`, the unsupported auth
 *    TYPE) survive on every node whose OWN auth was not edited. Dropping them
 *    would silently re-enable auth inheritance for the whole subtree.
 *
 * Pure: inputs are never mutated (the returned collection shares untouched
 * subtrees with the input; a value-identical item update keeps the original
 * items). Runtime-neutral — no renderer imports.
 */

import { readKey } from '../object-keys';
import { OC_STALE_KEY, staleFolderBag } from '../opencollection/stale-bag';
import type { Collection, CollectionItem } from '../types';
import {
  deletePassthroughBags,
  hasPassthroughBag,
  MAX_COLLECTION_TREE_DEPTH,
} from './passthrough-bags';
import { postmanGuardMarkers } from './postman/auth-guard';
import { attachPostmanSidecar, clearPostmanSidecar, POSTMAN_SIDECAR_KEY } from './postman/sidecar';

/** Structural equality for plain JSON-shaped values (auth, variables, scripts). */
function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Delete every bag (and the stale-bag marker) from `node` in place. */
function deleteBags<T extends object>(node: T): T {
  Reflect.deleteProperty(node, OC_STALE_KEY);
  return deletePassthroughBags(node);
}

/** Drop every bag from a (copied) node. */
function dropBags(item: CollectionItem): CollectionItem {
  if (!hasPassthroughBag(item)) return item;
  return deleteBags({ ...item });
}

/** Drop every bag except the Postman send-guard markers. */
function dropBagsKeepingGuard<T extends object>(item: T): T {
  if (!hasPassthroughBag(item)) return item;
  const markers = postmanGuardMarkers(item);
  const stripped = deleteBags({ ...item });
  return markers ? attachPostmanSidecar(stripped, markers) : stripped;
}

/**
 * Make a node's bags stale after an edit on or below it. Bags are dropped as
 * before (guard markers kept when `keepGuard`), except that a folder's OC bag
 * becomes a metadata-only stale bag: the exporter rebuilds the folder from it
 * instead of from nothing, so its description, docs and request defaults
 * survive, and never emits it verbatim.
 */
function markStale(item: CollectionItem, keepGuard: boolean): CollectionItem {
  const stale = item.type === 'folder' ? staleFolderBag(readKey(item, '_oc')) : undefined;
  const dropped = keepGuard ? dropBagsKeepingGuard(item) : dropBags(item);
  if (!stale) return dropped;
  return Object.assign({ ...dropped }, { _oc: stale, [OC_STALE_KEY]: true });
}

/** Whether `updates` changes the item's own auth (folder `auth` or `request.auth`). */
function editsOwnAuth(current: CollectionItem, updates: Partial<CollectionItem>): boolean {
  if ('auth' in updates && !sameValue(updates.auth, current.auth)) return true;
  return (
    'request' in updates &&
    !sameValue(
      (updates.request as { auth?: unknown } | undefined)?.auth,
      (current.request as { auth?: unknown } | undefined)?.auth
    )
  );
}

/** Ancestor folder ids on the path from the root to `itemId` (excludes the item). */
function ancestorPath(
  items: CollectionItem[],
  itemId: string,
  acc: string[] = []
): string[] | null {
  for (const i of items) {
    if (i.id === itemId) return acc;
    if (i.items) {
      const found = ancestorPath(i.items, itemId, [...acc, i.id]);
      if (found) return found;
    }
  }
  return null;
}

/** Lazily copy a sibling list only when one of its nodes changes or is removed. */
function editSiblings(
  items: CollectionItem[],
  edit: (item: CollectionItem) => CollectionItem | null
): CollectionItem[] {
  let next: CollectionItem[] | undefined;
  let index = 0;
  for (const item of items) {
    const edited = edit(item);
    if (!next && edited !== item) next = items.slice(0, index);
    if (next && edited !== null) next.push(edited);
    index++;
  }
  return next ?? items;
}

function withItems(item: CollectionItem, items: CollectionItem[]): CollectionItem {
  return items === item.items ? item : { ...item, items };
}

// Past MAX_COLLECTION_TREE_DEPTH the walk leaves deeper subtrees untouched
// rather than risking a stack overflow inside a store update.
function staleBagsByIds(items: CollectionItem[], ids: Set<string>, depth = 0): CollectionItem[] {
  if (depth > MAX_COLLECTION_TREE_DEPTH) return items;
  if (ids.size === 0) return items;
  return editSiblings(items, (i) => {
    const withChildren = i.items ? withItems(i, staleBagsByIds(i.items, ids, depth + 1)) : i;
    return ids.has(i.id) ? markStale(withChildren, true) : withChildren;
  });
}

function findItem(items: CollectionItem[], itemId: string): CollectionItem | undefined {
  for (const i of items) {
    if (i.id === itemId) return i;
    if (i.items) {
      const found = findItem(i.items, itemId);
      if (found) return found;
    }
  }
  return undefined;
}

/** The item's id plus all descendant ids — the set a drop target must not fall inside. */
function collectSubtreeIds(item: CollectionItem): Set<string> {
  const ids = new Set<string>([item.id]);
  const walk = (children: CollectionItem[]) => {
    for (const c of children) {
      ids.add(c.id);
      if (c.items) walk(c.items);
    }
  };
  if (item.items) walk(item.items);
  return ids;
}

function removeFromTree(items: CollectionItem[], itemId: string): CollectionItem[] {
  return editSiblings(items, (i) => {
    if (i.id === itemId) return null;
    return i.items ? withItems(i, removeFromTree(i.items, itemId)) : i;
  });
}

/**
 * `beforeId` takes precedence: the node is placed before that sibling wherever
 * it lives (so reordering onto a folder-nested sibling lands in that folder).
 * With only `parentId`, append into that folder. With neither, append to root.
 * Callers validate the target exists before pruning, or a miss drops the node.
 */
function insertIntoTree(
  items: CollectionItem[],
  node: CollectionItem,
  parentId: string | undefined,
  beforeId: string | undefined
): CollectionItem[] {
  if (beforeId) {
    const idx = items.findIndex((i) => i.id === beforeId);
    if (idx >= 0) {
      const next = [...items];
      next.splice(idx, 0, node);
      return next;
    }
    return editSiblings(items, (i) =>
      i.items ? withItems(i, insertIntoTree(i.items, node, parentId, beforeId)) : i
    );
  }
  if (parentId) {
    return editSiblings(items, (i) => {
      if (i.id === parentId && i.type === 'folder') {
        return { ...i, items: [...(i.items ?? []), node] };
      }
      return i.items ? withItems(i, insertIntoTree(i.items, node, parentId, beforeId)) : i;
    });
  }
  return [...items, node];
}

/**
 * Add `item` at the root or into folder `parentId`. A root add needs no
 * stripping (the new item has no `_oc` bag, which already defeats the root
 * shortcut); a nested add makes the target folder's and its ancestors' cached
 * child lists stale.
 */
export function addItem(col: Collection, item: CollectionItem, parentId?: string): Collection {
  if (!parentId) return { ...col, items: [...col.items, item] };
  const withItem = insertIntoTree(col.items, item, parentId, undefined);
  if (withItem === col.items) return col;
  const staleIds = new Set<string>(ancestorPath(withItem, item.id) ?? []);
  return { ...col, items: staleBagsByIds(withItem, staleIds) };
}

/**
 * Merge `updates` into item `itemId`. The item and every ancestor lose their
 * bags, but only the edited item's own guard markers die, and only when its
 * own auth changed. A value-identical re-save changes nothing: the original
 * items are kept so no bag on the path is dropped.
 */
export function updateItem(
  col: Collection,
  itemId: string,
  updates: Partial<CollectionItem>
): Collection {
  const fields = Object.keys(updates);
  const walk = (items: CollectionItem[]): CollectionItem[] =>
    editSiblings(items, (i) => {
      if (i.id === itemId) {
        if (fields.every((key) => sameValue(readKey(updates, key), readKey(i, key)))) return i;
        return markStale({ ...i, ...updates }, !editsOwnAuth(i, updates));
      }
      if (!i.items) return i;
      const next = walk(i.items);
      return next === i.items ? i : markStale({ ...i, items: next }, true);
    });
  const items = walk(col.items);
  return items === col.items ? col : { ...col, items };
}

/** Remove item `itemId`; its ancestor folders' cached child lists go stale. */
export function removeItem(col: Collection, itemId: string): Collection {
  const items = removeFromTree(col.items, itemId);
  if (items === col.items) return col;
  // Ancestors are computed before removal. Root-shortcut staleness is separate.
  const staleIds = new Set<string>(ancestorPath(col.items, itemId) ?? []);
  return { ...col, items: staleBagsByIds(items, staleIds) };
}

/**
 * Reparent into a folder and/or reorder relative to a sibling. Returns `col`
 * itself (same reference) for a no-op: unknown item, non-folder / own-subtree
 * target (cycle), same-parent drop without `beforeId`, or a missing/self/
 * descendant `beforeId`. Source and target ancestor chains plus the moved item
 * lose their bags.
 */
export function moveItem(
  col: Collection,
  itemId: string,
  target: { parentId?: string; beforeId?: string }
): Collection {
  const node = findItem(col.items, itemId);
  if (!node) return col;
  const subtreeIds = collectSubtreeIds(node);

  // Validate BEFORE pruning — an invalid target would otherwise remove the
  // node and fail to reinsert it (data loss).
  if (target.parentId) {
    const parent = findItem(col.items, target.parentId);
    if (parent?.type !== 'folder' || subtreeIds.has(target.parentId)) return col;
  }
  // Same parent (the root included) and no sibling to land before: nothing moves.
  if (!target.beforeId) {
    const currentParentId = (ancestorPath(col.items, itemId) ?? []).at(-1);
    if (target.parentId === currentParentId) return col;
  }
  if (target.beforeId) {
    if (
      target.beforeId === itemId ||
      subtreeIds.has(target.beforeId) ||
      !findItem(col.items, target.beforeId)
    ) {
      return col;
    }
  }

  const sourceAncestors = ancestorPath(col.items, itemId) ?? [];
  const pruned = removeFromTree(col.items, itemId);
  const inserted = insertIntoTree(pruned, node, target.parentId, target.beforeId);
  // Target ancestors come from the post-move tree so parentId, beforeId (which
  // can land the item in another folder) and root drops resolve uniformly.
  const targetAncestors = ancestorPath(inserted, itemId) ?? [];
  const staleIds = new Set<string>([itemId, ...sourceAncestors, ...targetAncestors]);
  return { ...col, items: staleBagsByIds(inserted, staleIds) };
}

/** Collection fields whose edit makes the root `_postman` sidecar stale. */
const ROOT_SIDECAR_STALE_KEYS = ['auth', 'variables', 'preRequestScript', 'testScript'] as const;

/**
 * Merge root-level `updates` (including a variables edit); a key passed as
 * `undefined` is removed. The root
 * `_postman` sidecar is cleared when auth / variables / scripts REALLY change
 * (file-collection reloads pass them back unchanged), keeping its send-guard
 * markers unless the root auth itself changed. Root `_oc` is deliberately kept:
 * the OpenCollection exporter re-checks root freshness against the live model.
 */
export function updateRoot(col: Collection, updates: Partial<Collection>): Collection {
  const merged = { ...col, ...updates };
  // An explicit `undefined` removes the field rather than leaving a hollow key.
  for (const key of Object.keys(updates) as (keyof Collection)[]) {
    if (updates[key] === undefined) delete merged[key];
  }
  // A reload brings the sidecar that belongs to its auth.
  if (POSTMAN_SIDECAR_KEY in updates) return merged;
  if (!ROOT_SIDECAR_STALE_KEYS.some((k) => k in updates && !sameValue(updates[k], col[k]))) {
    return merged;
  }
  const authEdited = 'auth' in updates && !sameValue(updates.auth, col.auth);
  const markers = authEdited ? undefined : postmanGuardMarkers(merged);
  clearPostmanSidecar(merged);
  return markers ? attachPostmanSidecar(merged, markers) : merged;
}

/**
 * Prepare a freshly cloned node for duplication, in place: it gets a new
 * identity, so it must not inherit the source's import bags, except the
 * Postman send-guard markers, which keep auth inheritance cut in the copy.
 */
export function stripForDuplicate<T extends object>(node: T): T {
  const markers = postmanGuardMarkers(node);
  deleteBags(node);
  return markers ? attachPostmanSidecar(node, markers) : node;
}

/**
 * Give a freshly minted `copy` of `source` only the Postman send-guard markers
 * (no other bag travels): a copy of an explicit `noauth` / unsupported-auth
 * request must stay blocked, never inherit. Returns `copy`.
 */
export function carryGuardMarkers<T extends object>(source: object, copy: T): T {
  const markers = postmanGuardMarkers(source);
  return markers ? attachPostmanSidecar(copy, markers) : copy;
}
