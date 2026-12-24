import { readKey, writeKey } from '@shared/object-keys';
import type { Collection, CollectionItem, CollectionRequest, KeyValue } from '@/types';
import {
  isUnchangedOnDisk,
  keepUnstoredFields,
  requestTarget,
  type StoredRequest,
  storedRequest,
} from './storedRequest';

/** Keep stable ids across a disk reload of a file-backed collection (moved from useFileCollectionStore). */
/**
 * OpenCollection ids are runtime metadata rather than serialized fields. Match
 * a fresh disk parse back to the already-open tree so workflows and request
 * tabs keep pointing at the same logical objects after an external reload.
 */
export function reconcileCollectionIds(existing: Collection, incoming: Collection): Collection {
  incoming.id = existing.id;
  incoming.variables = reconcileKeyValues(existing.variables, incoming.variables);

  const pool: CollectionItem[] = [];
  const collect = (items: CollectionItem[]): void => {
    for (const item of items) {
      pool.push(item);
      if (item.items) collect(item.items);
    }
  };
  collect(existing.items);
  const used = new Set<CollectionItem>();
  const storedByItem = new Map<CollectionItem, StoredRequest | undefined>();
  const stored = (item: CollectionItem): StoredRequest | undefined => {
    if (!storedByItem.has(item)) storedByItem.set(item, storedRequest(item));
    return storedByItem.get(item);
  };
  /** Same type and same content apart from the name and the ids. */
  const isSameContent = (previous: CollectionItem, next: CollectionItem): boolean =>
    previous.type === 'request' &&
    next.type === 'request' &&
    (next.request ? isUnchangedOnDisk(stored(previous), next.request) : !previous.request);
  /** A renamed item that was also edited: same operation, or a folder that kept a child. */
  const isSameTarget = (previous: CollectionItem, next: CollectionItem): boolean => {
    if (previous.type !== next.type) return false;
    if (previous.type === 'folder') return keptAChild(previous.items ?? [], next.items ?? []);
    const target = requestTarget(next.request);
    return target !== undefined && target === requestTarget(stored(previous)?.request);
  };

  const reconcileItems = (
    previousSiblings: CollectionItem[],
    nextSiblings: CollectionItem[]
  ): CollectionItem[] => {
    const matches = new Map<CollectionItem, CollectionItem>();

    // Claim every exact logical match before considering positional rename
    // fallback. This prevents a newly inserted sibling from stealing an id
    // that belongs to an unchanged item later in the array.
    for (const next of nextSiblings) {
      const exact = previousSiblings.find(
        (item) => !used.has(item) && item.type === next.type && item.name === next.name
      );
      if (exact) {
        used.add(exact);
        matches.set(next, exact);
      }
    }
    for (const next of nextSiblings) {
      if (matches.has(next)) continue;
      const globalExact = pool.filter(
        (item) => !used.has(item) && item.type === next.type && item.name === next.name
      );
      if (globalExact.length === 1 && globalExact[0]) {
        used.add(globalExact[0]);
        matches.set(next, globalExact[0]);
      }
    }

    // What is left was renamed, or removed and added. Only a sibling that says
    // the same thing is a rename: pairing by position would hand a deleted
    // request's id, and the tab opened from it, to an unrelated new one.
    for (const isRenameOf of [isSameContent, isSameTarget]) {
      for (const next of nextSiblings) {
        if (matches.has(next)) continue;
        const candidates = previousSiblings.filter(
          (item) => !used.has(item) && isRenameOf(item, next)
        );
        const renamed = candidates[0];
        if (!renamed || (isRenameOf === isSameTarget && candidates.length > 1)) continue;
        used.add(renamed);
        matches.set(next, renamed);
      }
    }

    return nextSiblings.map((next) => {
      const previous = matches.get(next);
      if (!previous) return next;

      next.id = previous.id;
      if (next.request && previous.request) {
        // An untouched file: keep what only memory holds (settings, secrets, a leftover body).
        next.request = isSameContent(previous, next)
          ? { ...previous.request, name: next.request.name }
          : keepUnstoredFields(
              previous.request,
              reconcileRequestIds(previous.request, next.request)
            );
      }
      if (next.items) next.items = reconcileItems(previous.items ?? [], next.items);
      return next;
    });
  };

  incoming.items = reconcileItems(existing.items, incoming.items);
  return incoming;
}

function keptAChild(children: CollectionItem[], nextChildren: CollectionItem[]): boolean {
  if (children.length === 0 && nextChildren.length === 0) return true;
  return nextChildren.some((child) =>
    children.some((item) => item.type === child.type && item.name === child.name)
  );
}

function reconcileRequestIds(
  existing: CollectionRequest,
  incoming: CollectionRequest
): CollectionRequest {
  incoming.id = existing.id;
  // `query` / `handshakeAuth`: Socket.IO collection items (#1209). Not every
  // request kind has every key; an absent one reconciles to `undefined`.
  for (const key of ['headers', 'params', 'metadata', 'query', 'handshakeAuth']) {
    writeKey(
      incoming,
      key,
      reconcileKeyValues(
        readKey(existing, key) as KeyValue[] | undefined,
        readKey(incoming, key) as KeyValue[] | undefined
      )
    );
  }
  return incoming;
}

function reconcileKeyValues(
  existing: KeyValue[] | undefined,
  incoming: KeyValue[] | undefined
): KeyValue[] | undefined {
  if (!incoming || !existing) return incoming;
  const used = new Set<KeyValue>();
  const matches = new Map<KeyValue, KeyValue>();
  for (const next of incoming) {
    const exact = existing.find((item) => !used.has(item) && item.key === next.key);
    if (exact) {
      used.add(exact);
      matches.set(next, exact);
    }
  }
  const unmatchedNext = incoming.filter((item) => !matches.has(item));
  const unmatchedExisting = existing.filter((item) => !used.has(item));
  if (unmatchedNext.length === unmatchedExisting.length) {
    unmatchedNext.forEach((next, index) => {
      const previous = unmatchedExisting[index];
      if (previous) matches.set(next, previous);
    });
  }
  return incoming.map((next) => {
    const previous = matches.get(next);
    if (previous) {
      next.id = previous.id;
    }
    return next;
  });
}
