import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection, CollectionItem, HttpRequest } from '@/types';
import { importOpenAPICollection } from '../../importers';

type Json = Record<string, unknown>;

export const json = (example: unknown): Json => ({
  requestBody: { content: { 'application/json': { example } } },
});
export const query = (name: string, example?: unknown): Json => ({
  name,
  in: 'query',
  schema: { type: 'string', ...(example !== undefined && { example }) },
});

/** A spec with these operations by "METHOD /path". */
export function spec(operations: Record<string, Json>, root: Json = {}): Json {
  const paths: Record<string, Json> = {};
  for (const [place, operation] of Object.entries(operations)) {
    const [method = '', path = ''] = place.split(' ');
    paths[path] = { ...paths[path], [method.toLowerCase()]: operation };
  }
  return {
    openapi: '3.0.0',
    info: { title: 'Shop' },
    servers: [{ url: 'https://api.shop.test' }],
    paths,
    ...root,
  };
}

/** The import as the store keeps it. */
export async function imported(document: Json, sourceUrl?: string): Promise<Collection> {
  const collection = await importOpenAPICollection(
    structuredClone(document),
    [],
    sourceUrl ? { sourceUrl } : {}
  );
  return useCollectionStore.getState().prepareCollection(collection);
}

export function allRequests(items: readonly CollectionItem[]): CollectionItem[] {
  return items.flatMap((item) => (item.items ? allRequests(item.items) : [item]));
}

export function requestNamed(collection: Collection, name: string): HttpRequest {
  const item = allRequests(collection.items).find((candidate) => candidate.name === name);
  if (item?.request?.type !== 'http') throw new Error(`No request "${name}"`);
  return item.request;
}

/** A copy of the collection in which the user edited one request. */
export function edited(
  collection: Collection,
  name: string,
  edit: (request: HttpRequest) => void
): Collection {
  const copy = structuredClone(collection);
  edit(requestNamed(copy, name));
  return copy;
}

export const rowsOf = (rows: HttpRequest['params']) =>
  Object.fromEntries(
    rows.map(({ key, value, enabled }) => [key, enabled ? value : `(off) ${value}`])
  );
