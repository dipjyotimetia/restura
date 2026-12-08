import { beforeEach, describe, expect, it, vi } from 'vitest';

const introspectSchema = vi.hoisted(() => vi.fn());
vi.mock('@/features/graphql/lib/introspection', () => ({ introspectSchema }));

import type { IntrospectionResult } from '@/features/graphql/types';
import {
  hydrateSchemaCache,
  MAX_CACHED_SCHEMAS,
  persistedSchemaCache,
  pruneSchemaCache,
  schemaCacheKey,
  useGraphQLSchemaStore,
} from '../useGraphQLSchemaStore';

const URL = 'https://api.example.com/graphql';
const ok = (n: number) => ({
  success: true,
  schema: { n },
  endpoint: URL,
  timestamp: Date.now(),
});

beforeEach(() => {
  introspectSchema.mockReset();
  useGraphQLSchemaStore.setState({ schemas: {}, errors: {}, loading: {} });
});

describe('useGraphQLSchemaStore.fetchSchema', () => {
  it('serves a fresh cached schema without re-introspecting', async () => {
    introspectSchema.mockResolvedValueOnce(ok(1));
    await useGraphQLSchemaStore.getState().fetchSchema(URL);
    await useGraphQLSchemaStore.getState().fetchSchema(URL);
    expect(introspectSchema).toHaveBeenCalledTimes(1);
  });

  it('force bypasses the TTL (explicit Refresh)', async () => {
    introspectSchema.mockResolvedValueOnce(ok(1)).mockResolvedValueOnce(ok(2));
    await useGraphQLSchemaStore.getState().fetchSchema(URL);
    const result = await useGraphQLSchemaStore.getState().fetchSchema(URL, { force: true });
    expect(introspectSchema).toHaveBeenCalledTimes(2);
    expect(result.schema).toEqual({ n: 2 });
    // `force` is a store option — it never reaches the introspection call.
    expect(introspectSchema.mock.calls[1]?.[1]).not.toHaveProperty('force');
  });

  it('force also retries a cached failure inside its 5-minute window', async () => {
    introspectSchema.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(ok(3));
    const failed = await useGraphQLSchemaStore.getState().fetchSchema(URL);
    expect(failed).toMatchObject({ success: false, error: 'boom' });
    expect((await useGraphQLSchemaStore.getState().fetchSchema(URL)).success).toBe(false);
    expect((await useGraphQLSchemaStore.getState().fetchSchema(URL, { force: true })).success).toBe(
      true
    );
  });
});

describe('useGraphQLSchemaStore failure handling (G-5) and keying (G-15d)', () => {
  it('a failed forced refresh keeps the previous good schema', async () => {
    introspectSchema.mockResolvedValueOnce(ok(1)).mockRejectedValueOnce(new Error('down'));
    await useGraphQLSchemaStore.getState().fetchSchema(URL);
    const failed = await useGraphQLSchemaStore.getState().fetchSchema(URL, { force: true });
    expect(failed).toMatchObject({ success: false, error: 'down' });
    const state = useGraphQLSchemaStore.getState();
    expect(state.schemas[URL]?.schema).toEqual({ n: 1 });
    expect(state.errors[URL]?.error).toBe('down');
  });

  it('a later success clears the stored error', async () => {
    introspectSchema.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(ok(2));
    await useGraphQLSchemaStore.getState().fetchSchema(URL);
    await useGraphQLSchemaStore.getState().fetchSchema(URL, { force: true });
    expect(useGraphQLSchemaStore.getState().errors[URL]).toBeUndefined();
    expect(useGraphQLSchemaStore.getState().schemas[URL]?.schema).toEqual({ n: 2 });
  });

  it('keys the cache by the resolved URL, not the raw {{host}} text', async () => {
    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const spy = vi.spyOn(useEnvironmentStore.getState(), 'resolveVariables');
    spy.mockImplementation((t: string) => t.replace('{{host}}', 'a.example.com'));
    const raw = '{{host}}/graphql';
    introspectSchema.mockResolvedValue(ok(1));
    await useGraphQLSchemaStore.getState().fetchSchema(raw);
    spy.mockImplementation((t: string) => t.replace('{{host}}', 'b.example.com'));
    await useGraphQLSchemaStore.getState().fetchSchema(raw);
    expect(introspectSchema).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

describe('schemaCacheKey', () => {
  it('keeps plain URLs and dynamic {{$…}} URLs as their own key', async () => {
    expect(schemaCacheKey('https://a.example/graphql')).toBe('https://a.example/graphql');
    expect(schemaCacheKey('https://a/{{$guid}}')).toBe('https://a/{{$guid}}');
  });

  it('falls back to the raw URL when variable resolution throws or changes nothing', async () => {
    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const spy = vi.spyOn(useEnvironmentStore.getState(), 'resolveVariables');
    spy.mockImplementation(() => {
      throw new Error('bad');
    });
    expect(schemaCacheKey('{{h}}/g')).toBe('{{h}}/g');
    spy.mockImplementation((t: string) => t);
    expect(schemaCacheKey('{{h}}/g')).toBe('{{h}}/g');
    spy.mockRestore();
  });

  it('appends a stable hash of the resolved URL and never the resolved text', async () => {
    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const spy = vi.spyOn(useEnvironmentStore.getState(), 'resolveVariables');
    spy.mockImplementation((t: string) => t.replace('{{h}}', 'secret-host'));
    const a = schemaCacheKey('{{h}}/g');
    expect(a).toMatch(/^\{\{h\}\}\/g#env:[0-9a-f]+$/);
    expect(a).not.toContain('secret-host');
    expect(schemaCacheKey('{{h}}/g')).toBe(a);
    spy.mockImplementation((t: string) => t.replace('{{h}}', 'other'));
    expect(schemaCacheKey('{{h}}/g')).not.toBe(a);
    spy.mockRestore();
  });

  it('resolves with the given collection scope (fetchSchema pins it from tabId)', async () => {
    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const spy = vi.spyOn(useEnvironmentStore.getState(), 'resolveVariables');
    spy.mockImplementation((t: string, scope?: { collectionId: string | null }) =>
      t.replace('{{h}}', scope?.collectionId ?? 'active')
    );
    expect(schemaCacheKey('{{h}}/g', { collectionId: 'c1' })).not.toBe(schemaCacheKey('{{h}}/g'));
    expect(spy).toHaveBeenLastCalledWith('{{h}}/g', undefined);

    introspectSchema.mockResolvedValueOnce(ok(1));
    await useGraphQLSchemaStore.getState().fetchSchema('{{h}}/g', { tabId: 'no-such-tab' });
    // An unknown tab has no collection: resolved with `null`, not the active tab's scope.
    expect(spy).toHaveBeenCalledWith('{{h}}/g', { collectionId: null });
    expect(introspectSchema).toHaveBeenCalledWith('{{h}}/g', { tabId: 'no-such-tab' });
    spy.mockRestore();
  });
});

describe('useGraphQLSchemaStore cache semantics and accessors', () => {
  it('returns a cached failure inside the error window without re-introspecting', async () => {
    introspectSchema.mockResolvedValueOnce({
      success: false,
      schema: null,
      error: 'nope',
      endpoint: URL,
      timestamp: Date.now(),
    });
    await useGraphQLSchemaStore.getState().fetchSchema(URL);
    const again = await useGraphQLSchemaStore.getState().fetchSchema(URL);
    expect(again.error).toBe('nope');
    expect(introspectSchema).toHaveBeenCalledTimes(1);
  });

  it('re-introspects when a cached schema is older than an hour', async () => {
    useGraphQLSchemaStore.setState({
      schemas: { [URL]: { ...ok(1), timestamp: Date.now() - 61 * 60 * 1000 } as never },
    });
    introspectSchema.mockResolvedValueOnce(ok(2));
    const r = await useGraphQLSchemaStore.getState().fetchSchema(URL);
    expect(r.schema).toEqual({ n: 2 });
  });

  it('re-introspects when a cached failure is older than five minutes', async () => {
    useGraphQLSchemaStore.setState({
      errors: {
        [URL]: {
          success: false,
          schema: null,
          error: 'old',
          endpoint: URL,
          timestamp: Date.now() - 6 * 60 * 1000,
        },
      },
    });
    introspectSchema.mockResolvedValueOnce(ok(5));
    expect((await useGraphQLSchemaStore.getState().fetchSchema(URL)).success).toBe(true);
  });

  it('reports "Unknown error" when introspection throws a non-Error', async () => {
    introspectSchema.mockRejectedValueOnce('str');
    const r = await useGraphQLSchemaStore.getState().fetchSchema(URL);
    expect(r).toMatchObject({ success: false, error: 'Unknown error' });
  });

  it('tracks loading while introspection is in flight', async () => {
    let resolve: (v: unknown) => void = () => {};
    introspectSchema.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const p = useGraphQLSchemaStore.getState().fetchSchema(URL);
    expect(useGraphQLSchemaStore.getState().isLoading(URL)).toBe(true);
    resolve(ok(1));
    await p;
    expect(useGraphQLSchemaStore.getState().isLoading(URL)).toBe(false);
    expect(useGraphQLSchemaStore.getState().isLoading('https://never.example')).toBe(false);
  });

  it('getSchema prefers the good schema, falls back to the error, else null', () => {
    const err = { success: false, schema: null, error: 'e', endpoint: URL, timestamp: 1 };
    const s = useGraphQLSchemaStore.getState();
    expect(s.getSchema(URL)).toBeNull();
    useGraphQLSchemaStore.setState({ errors: { [URL]: err } });
    expect(useGraphQLSchemaStore.getState().getSchema(URL)).toEqual(err);
    useGraphQLSchemaStore.setState({ schemas: { [URL]: ok(1) as never } });
    expect(useGraphQLSchemaStore.getState().getSchema(URL)?.success).toBe(true);
  });

  it('clearSchema drops both schema and error for one endpoint; clearAllSchemas drops all', () => {
    const err = { success: false, schema: null, error: 'e', endpoint: URL, timestamp: 1 };
    useGraphQLSchemaStore.setState({
      schemas: { [URL]: ok(1) as never, other: ok(2) as never },
      errors: { [URL]: err },
    });
    useGraphQLSchemaStore.getState().clearSchema(URL);
    expect(useGraphQLSchemaStore.getState().schemas).not.toHaveProperty(URL);
    expect(useGraphQLSchemaStore.getState().errors).toEqual({});
    expect(useGraphQLSchemaStore.getState().schemas).toHaveProperty('other');
    useGraphQLSchemaStore.getState().clearAllSchemas();
    expect(useGraphQLSchemaStore.getState().schemas).toEqual({});
  });

  it('setActiveEndpoint stores and clears the active endpoint', () => {
    useGraphQLSchemaStore.getState().setActiveEndpoint(URL);
    expect(useGraphQLSchemaStore.getState().activeEndpoint).toBe(URL);
    useGraphQLSchemaStore.getState().setActiveEndpoint(null);
    expect(useGraphQLSchemaStore.getState().activeEndpoint).toBeNull();
  });
});

describe('schema cache bounds and persisted form', () => {
  const HOUR = 60 * 60 * 1000;
  const NOW = 10 * HOUR;
  const __schema = {
    description: null,
    queryType: { name: 'Query' },
    mutationType: null,
    subscriptionType: null,
    types: [{ kind: 'OBJECT', name: 'Query', fields: [] }],
    directives: [],
  };
  const introspected = (endpoint: string, timestamp: number): IntrospectionResult =>
    ({
      success: true,
      schema: {
        queryType: __schema.queryType,
        mutationType: null,
        subscriptionType: null,
        types: __schema.types,
        directives: [],
      },
      introspection: { __schema },
      endpoint,
      timestamp,
    }) as never;

  it('never drops an entry for its age (the last good schema is served at any age)', () => {
    const schemas = {
      fresh: introspected('fresh', NOW - HOUR + 1),
      old: introspected('old', NOW - 30 * 24 * HOUR),
    };
    expect(pruneSchemaCache(schemas)).toBe(schemas);
  });

  it('keeps an old schema through load and through other endpoints fetching', async () => {
    const old = introspected(URL, Date.now() - 7 * 24 * HOUR);
    const loaded = hydrateSchemaCache(
      JSON.parse(JSON.stringify(persistedSchemaCache({ [URL]: old })))
    );
    expect(loaded[URL]?.schema).toEqual(old.schema);

    useGraphQLSchemaStore.setState({ schemas: loaded });
    const other = 'https://other.example.com/graphql';
    introspectSchema.mockResolvedValueOnce(introspected(other, Date.now()));
    await useGraphQLSchemaStore.getState().fetchSchema(other);
    expect(useGraphQLSchemaStore.getState().getSchema(URL)?.timestamp).toBe(old.timestamp);
    expect(useGraphQLSchemaStore.getState().getSchema(other)?.success).toBe(true);
  });

  it('keeps only the most recently fetched MAX_CACHED_SCHEMAS entries', () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_CACHED_SCHEMAS + 5 }, (_, i) => [
        `e${i}`,
        introspected(`e${i}`, NOW - 1000 + i),
      ])
    );
    const pruned = pruneSchemaCache(many);
    expect(Object.keys(pruned)).toHaveLength(MAX_CACHED_SCHEMAS);
    expect(pruned).not.toHaveProperty('e0');
    expect(pruned).toHaveProperty(`e${MAX_CACHED_SCHEMAS + 4}`);
  });

  it('returns the same map when nothing is dropped', () => {
    const schemas = { a: introspected('a', NOW) };
    expect(pruneSchemaCache(schemas)).toBe(schemas);
  });

  it('caps the in-memory cache on write', async () => {
    useGraphQLSchemaStore.setState({
      schemas: Object.fromEntries(
        Array.from({ length: MAX_CACHED_SCHEMAS }, (_, i) => [
          `old${i}`,
          introspected(`old${i}`, Date.now() - 1000 + i),
        ])
      ),
    });
    introspectSchema.mockResolvedValueOnce(introspected(URL, Date.now()));
    await useGraphQLSchemaStore.getState().fetchSchema(URL);
    const { schemas } = useGraphQLSchemaStore.getState();
    expect(Object.keys(schemas)).toHaveLength(MAX_CACHED_SCHEMAS);
    expect(schemas).toHaveProperty(URL);
    expect(schemas).not.toHaveProperty('old0');
  });

  it('persists introspection without the derivable schema and rebuilds it on load', () => {
    const entry = introspected('a', NOW);
    const persisted = persistedSchemaCache({ a: entry, gone: { endpoint: 'gone' } as never });
    expect(Object.keys(persisted)).toEqual(['a']);
    expect(persisted.a).not.toHaveProperty('schema');
    expect(persisted.a?.introspection).toEqual(entry.introspection);

    const loaded = hydrateSchemaCache(JSON.parse(JSON.stringify(persisted)));
    expect(loaded.a?.schema).toEqual(entry.schema);
  });

  it('keeps a legacy entry that has only `schema`, and prunes malformed rows on load', () => {
    const legacy = { ...introspected('l', NOW), introspection: undefined };
    expect(persistedSchemaCache({ l: legacy }).l?.schema).toEqual(legacy.schema);
    const loaded = hydrateSchemaCache({
      l: legacy,
      old: introspected('o', NOW - 2 * HOUR),
      broken: null,
    });
    expect(Object.keys(loaded).sort()).toEqual(['l', 'old']);
    expect(loaded.l?.schema).toEqual(legacy.schema);
    expect(hydrateSchemaCache(null)).toEqual({});
  });
});
