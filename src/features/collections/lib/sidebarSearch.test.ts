import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem, HistoryItem, HttpRequest } from '@/types';
import {
  filterCollectionTree,
  groupHistory,
  historyBucket,
  historyItemMatches,
  historyItemMatchesFilter,
  historySessionSummary,
  historyTarget,
  historyTime,
  presentHistoryFilters,
  splitTarget,
} from './sidebarSearch';

const http = (name: string, url = 'https://x.dev'): HttpRequest => ({
  id: name,
  name,
  type: 'http',
  method: 'GET',
  url,
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
});
const req = (name: string, url?: string): CollectionItem => ({
  id: name,
  name,
  type: 'request',
  request: http(name, url),
});
const folder = (name: string, items: CollectionItem[]): CollectionItem => ({
  id: name,
  name,
  type: 'folder',
  items,
});

const collections: Collection[] = [
  {
    id: 'c1',
    name: 'Shop API',
    items: [
      folder('Users', [req('List users'), folder('Admin', [req('Ban user', 'https/x.dev/ban')])]),
      req('Health'),
    ],
  },
  { id: 'c2', name: 'Billing', items: [req('Invoices', 'https://pay.dev/invoices')] },
];

describe('filterCollectionTree', () => {
  it('returns everything for an empty query', () => {
    expect(filterCollectionTree(collections, '  ')).toBe(collections);
  });

  it('finds requests nested in folders and keeps only the path to them', () => {
    const out = filterCollectionTree(collections, 'ban');
    expect(out).toHaveLength(1);
    const users = out[0]?.items[0];
    expect(users?.name).toBe('Users');
    expect(users?.items?.map((i) => i.name)).toEqual(['Admin']);
    expect(users?.items?.[0]?.items?.map((i) => i.name)).toEqual(['Ban user']);
  });

  it('keeps a whole subtree when a folder or collection name matches, and matches URLs', () => {
    expect(filterCollectionTree(collections, 'users')[0]?.items[0]?.items).toHaveLength(2);
    expect(filterCollectionTree(collections, 'shop')[0]).toBe(collections[0]);
    expect(filterCollectionTree(collections, 'pay.dev').map((c) => c.name)).toEqual(['Billing']);
    expect(filterCollectionTree(collections, 'zzz')).toEqual([]);
  });
});

describe('historyItemMatchesFilter', () => {
  const entry = (request: HistoryItem['request']): HistoryItem => ({
    id: 'h',
    request,
    timestamp: 0,
  });
  const ws = entry({ id: 'w', name: 'Feed', type: 'websocket', url: 'wss://x' } as never);
  const get = entry(http('Get'));

  it('keeps everything with no filter', () => {
    expect(historyItemMatchesFilter(ws, 'all')).toBe(true);
    expect(historyItemMatchesFilter(get, 'all')).toBe(true);
  });

  it('filters HTTP by method and other protocols by protocol', () => {
    expect(historyItemMatchesFilter(get, 'GET')).toBe(true);
    expect(historyItemMatchesFilter(get, 'POST')).toBe(false);
    expect(historyItemMatchesFilter(ws, 'GET')).toBe(false);
    expect(historyItemMatchesFilter(ws, 'websocket')).toBe(true);
    expect(historyItemMatchesFilter(get, 'websocket')).toBe(false);
  });

  it('offers only the filters that would show something, in one order', () => {
    const purge = entry({ ...http('Purge'), method: 'PURGE' } as never);
    const post = entry({ ...http('Post'), method: 'POST' });
    expect(presentHistoryFilters([ws, purge, post, get, get])).toEqual([
      'GET',
      'POST',
      'websocket',
    ]);
    expect(presentHistoryFilters([])).toEqual([]);
  });
});

describe('historyItemMatches', () => {
  const item = (request: HistoryItem['request'], resolvedUrl?: string): HistoryItem => ({
    id: 'h',
    request,
    timestamp: 0,
    ...(resolvedUrl ? { resolvedUrl } : {}),
  });

  it('matches name, URL, resolved URL and method', () => {
    const h = item(http('Get users', 'https://{{host}}/users'), 'https://api.dev/users');
    expect(historyItemMatches(h, 'get users')).toBe(true);
    expect(historyItemMatches(h, '{{host}}')).toBe(true);
    expect(historyItemMatches(h, 'api.dev')).toBe(true);
    expect(historyItemMatches(h, 'GET')).toBe(true);
    expect(historyItemMatches(h, 'post')).toBe(false);
    expect(historyItemMatches(h, '')).toBe(true);
  });

  it('matches gRPC service and method', () => {
    const grpc = item({
      id: 'g',
      name: 'Greet',
      type: 'grpc',
      url: 'localhost:50051',
      service: 'helloworld.Greeter',
      method: 'SayHello',
    } as HistoryItem['request']);
    expect(historyItemMatches(grpc, 'greeter')).toBe(true);
    expect(historyItemMatches(grpc, 'sayhello')).toBe(true);
  });

  it('handles streaming-session entries: brokers, topics and URLs (#904)', () => {
    const kafka = item({
      id: 'k',
      name: 'Orders',
      type: 'kafka',
      connection: { bootstrapBrokers: ['b1:9092', 'b2:9092'] },
      produce: { topic: 'orders-out' },
      consume: { topics: ['orders-in'] },
    } as unknown as HistoryItem['request']);
    const mqtt = item({
      id: 'm',
      name: 'Sensors',
      type: 'mqtt',
      connection: { brokerUrl: 'mqtt://broker.test' },
    } as unknown as HistoryItem['request']);
    const ws = item({ id: 'w', name: 'Feed', type: 'websocket', url: 'wss://feed.test' } as never);
    expect(historyTarget(kafka)).toBe('b1:9092, b2:9092');
    expect(historyTarget(mqtt)).toBe('mqtt://broker.test');
    expect(historyTarget(ws)).toBe('wss://feed.test');
    expect(historyItemMatches(kafka, 'orders-in')).toBe(true);
    expect(historyItemMatches(kafka, 'b2:9092')).toBe(true);
    expect(historyItemMatches(mqtt, 'broker.test')).toBe(true);
    expect(historyItemMatchesFilter(kafka, 'kafka')).toBe(true);
    expect(historyItemMatchesFilter(kafka, 'GET')).toBe(false);
    expect(historySessionSummary(ws)).toBeUndefined();
    expect(
      historySessionSummary({
        session: { startedAt: 0, endedAt: 1, sent: 3, received: 12, sample: [], omitted: 15 },
      })
    ).toBe('3 sent, 12 received');
  });
});

describe('history buckets', () => {
  const now = new Date(2026, 9, 1, 15, 0, 0).getTime(); // Thu 1 Oct, 15:00 local
  const at = (d: number, h = 12) => new Date(2026, 9, d, h, 0, 0).getTime();

  it('buckets by calendar day', () => {
    expect(historyBucket(at(1, 0), now)).toBe('Today');
    expect(historyBucket(new Date(2026, 8, 30, 23).getTime(), now)).toBe('Yesterday');
    expect(historyBucket(new Date(2026, 8, 26, 9).getTime(), now)).toBe('Earlier this week');
    expect(historyBucket(new Date(2026, 8, 24, 9).getTime(), now)).toBe('Older');
  });

  it('shows the part of the date that the bucket heading does not say', () => {
    const timestamp = at(1, 9);
    const time = new Date(timestamp).toLocaleTimeString(undefined, { timeStyle: 'short' });
    for (const bucket of ['Today', 'Yesterday'] as const) {
      expect(historyTime(timestamp, bucket)).not.toMatch(/Oct|Thu/);
    }
    expect(historyTime(timestamp, 'Today')).toBe(time);
    expect(historyTime(timestamp, 'Earlier this week')).toMatch(/Thu/);
    expect(historyTime(timestamp, 'Older', timestamp)).toMatch(/Oct/);
    expect(historyTime(timestamp, 'Older', timestamp)).not.toMatch(/20\d\d/);
    const nextYear = timestamp + 366 * 24 * 60 * 60 * 1000;
    expect(historyTime(timestamp, 'Older', nextYear)).toMatch(/20\d\d/);
  });

  it('groups consecutive items, preserving order', () => {
    const items = [
      { timestamp: at(1) },
      { timestamp: at(1, 9) },
      { timestamp: new Date(2026, 8, 1).getTime() },
    ];
    expect(groupHistory(items, now).map((g) => [g.bucket, g.items.length])).toEqual([
      ['Today', 2],
      ['Older', 1],
    ]);
  });
});

describe('historyTarget of a URL with params', () => {
  it('shows the query, so sends that differ in it can be told apart and found', () => {
    const entry = (value: string) =>
      ({
        request: {
          ...http('r', 'https://x.dev/echo'),
          params: [{ id: 'p', key: 'i', value, enabled: true }],
        },
      }) as HistoryItem;
    expect(historyTarget(entry('5'))).toBe('https://x.dev/echo?i=5');
    expect(historyItemMatches(entry('5'), 'i=5')).toBe(true);
    expect(historyTarget({ ...entry('5'), resolvedUrl: 'https://x.dev/echo?i=6' })).toBe(
      'https://x.dev/echo?i=6'
    );
  });
});

it('splits a target into host and path, without the scheme', () => {
  expect(splitTarget('https://x.dev/a/b?q=1')).toEqual({ host: 'x.dev', path: '/a/b?q=1' });
  expect(splitTarget('{{base}}/a')).toEqual({ host: '{{base}}', path: '/a' });
  expect(splitTarget('catalog.v1.Products')).toEqual({ host: 'catalog.v1.Products', path: '' });
});
