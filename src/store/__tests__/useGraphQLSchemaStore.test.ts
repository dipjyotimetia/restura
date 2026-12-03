import { beforeEach, describe, expect, it, vi } from 'vitest';

const introspectSchema = vi.hoisted(() => vi.fn());
vi.mock('@/features/graphql/lib/introspection', () => ({ introspectSchema }));

import { useGraphQLSchemaStore } from '../useGraphQLSchemaStore';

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
