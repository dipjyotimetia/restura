import { buildDisplayUrl } from '@/features/http/lib/urlQuery';
import type { Collection, CollectionItem, HistoryItem, HistoryRequestType } from '@/types';

/**
 * Prune collections to what matches `query` (case-insensitive substring).
 * A collection or folder whose own name matches keeps its whole subtree;
 * otherwise only matching descendants (and the folders leading to them) stay.
 * Requests also match on their URL.
 */
export function filterCollectionTree(collections: Collection[], query: string): Collection[] {
  const q = query.trim().toLowerCase();
  if (!q) return collections;
  const out: Collection[] = [];
  for (const collection of collections) {
    if (collection.name.toLowerCase().includes(q)) {
      out.push(collection);
      continue;
    }
    const items = pruneItems(collection.items, q);
    if (items.length > 0) out.push({ ...collection, items });
  }
  return out;
}

function itemMatches(item: CollectionItem, q: string): boolean {
  if (item.name.toLowerCase().includes(q)) return true;
  const url = item.request && 'url' in item.request ? item.request.url : undefined;
  return typeof url === 'string' && url.toLowerCase().includes(q);
}

function pruneItems(items: CollectionItem[], q: string): CollectionItem[] {
  const out: CollectionItem[] = [];
  for (const item of items) {
    if (itemMatches(item, q)) {
      out.push(item);
    } else if (item.type === 'folder') {
      const children = pruneItems(item.items ?? [], q);
      if (children.length > 0) out.push({ ...item, items: children });
    }
  }
  return out;
}

// A Record, so a protocol that history starts to record does not compile without its filter.
const PROTOCOL_FILTERS: Record<Exclude<HistoryRequestType, 'http'>, true> = {
  grpc: true,
  sse: true,
  mcp: true,
  websocket: true,
  socketio: true,
  kafka: true,
  mqtt: true,
};
export const HISTORY_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
] as const;

/** `all`, an HTTP method (`GET`) or a protocol (`grpc`). */
export type HistoryFilter =
  'all' | (typeof HISTORY_METHODS)[number] | Exclude<HistoryRequestType, 'http'>;

export const HISTORY_FILTERS: readonly HistoryFilter[] = [
  'all',
  ...HISTORY_METHODS,
  ...(Object.keys(PROTOCOL_FILTERS) as Array<Exclude<HistoryRequestType, 'http'>>),
];

/** The filter chip an entry belongs to; none for an HTTP extension method. */
function historyFilterOf({ request }: HistoryItem): HistoryFilter | undefined {
  if (request.type !== 'http') return request.type;
  return HISTORY_METHODS.find((method) => method === request.method);
}

/** Whether a history entry passes the sidebar chip filter. */
export function historyItemMatchesFilter(item: HistoryItem, filter: HistoryFilter): boolean {
  return filter === 'all' || historyFilterOf(item) === filter;
}

/** The filters that would show something, in one order. */
export function presentHistoryFilters(history: readonly HistoryItem[]): HistoryFilter[] {
  const present = new Set(history.map(historyFilterOf));
  return HISTORY_FILTERS.filter((filter) => present.has(filter));
}

/**
 * What a history entry targets, for display: the gRPC service, the Kafka
 * brokers or MQTT broker of a session (#904), otherwise the URL as sent.
 */
export function historyTarget(item: Pick<HistoryItem, 'request' | 'resolvedUrl'>): string {
  const r = item.request;
  if (r.type === 'grpc') return r.service;
  if (r.type === 'kafka') return r.connection.bootstrapBrokers.join(', ');
  if (r.type === 'mqtt') return r.connection.brokerUrl;
  const url = item.resolvedUrl ?? r.url;
  // Its credentials were blanked when the entry was stored.
  return 'params' in r && !url.includes('?') ? buildDisplayUrl(url, r.params ?? []) : url;
}

/** The host and the path of a target, so that a narrow row can keep its path. No scheme. */
export function splitTarget(target: string): { host: string; path: string } {
  const bare = target.replace(/^[a-z][a-z\d+.-]*:\/\//i, '');
  const slash = bare.indexOf('/');
  return slash < 0
    ? { host: bare, path: '' }
    : { host: bare.slice(0, slash), path: bare.slice(slash) };
}

/** Message counts of a streaming-session entry (`3 sent, 12 received`), or undefined. */
export function historySessionSummary(item: Pick<HistoryItem, 'session'>): string | undefined {
  const session = item.session;
  if (!session) return undefined;
  return `${session.sent} sent, ${session.received} received`;
}

/** Whether a history entry matches the sidebar search text. */
export function historyItemMatches(item: HistoryItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const r = item.request;
  const fields: Array<string | undefined> = [r.name, item.resolvedUrl, historyTarget(item)];
  if ('url' in r) fields.push(r.url);
  if (r.type === 'http') fields.push(r.method);
  if (r.type === 'grpc') fields.push(r.service, r.method);
  if (r.type === 'kafka') fields.push(...r.consume.topics, r.produce.topic);
  if (r.type === 'socketio') fields.push(r.namespace, ...r.subscribedEvents);
  return fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(q));
}

/** When an entry ran, as short as its bucket heading allows: the row's title has it in full. */
export function historyTime(
  timestamp: number,
  bucket: HistoryBucket,
  now: number = Date.now()
): string {
  const date = new Date(timestamp);
  if (bucket === 'Earlier this week') {
    return date.toLocaleDateString(undefined, { weekday: 'short' });
  }
  if (bucket === 'Older') {
    const thisYear = date.getFullYear() === new Date(now).getFullYear();
    return date.toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      ...(!thisYear && { year: 'numeric' }),
    });
  }
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export type HistoryBucket = 'Today' | 'Yesterday' | 'Earlier this week' | 'Older';

/** Calendar bucket for a history timestamp, relative to `now` (local time). */
export function historyBucket(timestamp: number, now: number = Date.now()): HistoryBucket {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const day = 24 * 60 * 60 * 1000;
  if (timestamp >= today) return 'Today';
  if (timestamp >= today - day) return 'Yesterday';
  if (timestamp >= today - 6 * day) return 'Earlier this week';
  return 'Older';
}

/** Group newest-first history into consecutive date buckets, preserving order. */
export function groupHistory<T extends { timestamp: number }>(
  items: T[],
  now: number = Date.now()
): Array<{ bucket: HistoryBucket; items: T[] }> {
  const groups: Array<{ bucket: HistoryBucket; items: T[] }> = [];
  for (const item of items) {
    const bucket = historyBucket(item.timestamp, now);
    const last = groups[groups.length - 1];
    if (last?.bucket === bucket) last.items.push(item);
    else groups.push({ bucket, items: [item] });
  }
  return groups;
}
