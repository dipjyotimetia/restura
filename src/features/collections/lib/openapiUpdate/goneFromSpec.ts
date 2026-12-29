import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection, OpenApiImport } from '@/types';
import { readOpenApiImport } from './importedRequest';

const NONE: ReadonlySet<string> = new Set();
const cache = new WeakMap<OpenApiImport, ReadonlySet<string>>();

/** Ids of the requests whose operation the last imported spec does not have. */
export function goneFromSpec(collection: Collection): ReadonlySet<string> {
  const { openapiImport } = collection;
  // It is read from storage unchecked, and the sidebar must not fail on a damaged one.
  if (typeof openapiImport !== 'object' || openapiImport === null) return NONE;
  let ids = cache.get(openapiImport);
  if (!ids) {
    const operations = readOpenApiImport(collection)?.operations ?? [];
    ids = new Set(operations.filter(({ gone }) => gone).map(({ itemId }) => itemId));
    cache.set(openapiImport, ids);
  }
  return ids;
}

/** The user keeps the request: from now on it is their own, and later updates leave it alone. */
export function keepGoneRequest(collectionId: string, itemId: string): void {
  const store = useCollectionStore.getState();
  const openapiImport = store.getCollectionById(collectionId)?.openapiImport;
  if (!openapiImport) return;
  store.updateCollection(collectionId, {
    openapiImport: {
      ...openapiImport,
      operations: openapiImport.operations.filter(
        (operation) => !(operation.gone && operation.itemId === itemId)
      ),
    },
  });
}
