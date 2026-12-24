import type { CollectionItem } from '@/types';

/** Ids are runtime metadata, and "empty" is written differently in memory and on disk. */
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map((entry) => comparable(entry) ?? null);
    return items.length > 0 ? items : undefined;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([key]) => key !== 'id')
      .map(([key, entry]) => [key, comparable(entry)] as const)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return entries.length > 0 ? entries : undefined;
  }
  return value === null || value === '' ? undefined : value;
}

/** What a saved request says, ignoring ids: equal keys mean the same request. */
export function requestContentKey(item: Pick<CollectionItem, 'name' | 'request'>): string {
  return JSON.stringify(comparable({ name: item.name, request: item.request })) ?? '';
}
