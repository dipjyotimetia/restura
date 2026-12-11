import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from '@/types';
import { lazyProtocol } from '../lazyProtocol';
import type { ProtocolModule, ProtocolStreamHandle, RunContext } from '../types';

const ctx: RunContext = { signal: new AbortController().signal, variables: {} };
const request = { id: 'r1', type: 'http' } as unknown as Request;
const response = { status: 200 } as unknown as Response;

function fullModule(overrides: Partial<ProtocolModule> = {}): ProtocolModule {
  return {
    id: 'fake',
    label: 'Fake',
    tabType: 'http',
    defaultRequest: () => request,
    runRequest: vi.fn(async () => response),
    ...overrides,
  };
}

const meta = {
  id: 'fake',
  label: 'Fake',
  tabType: 'http' as const,
  defaultRequest: () => request,
};

describe('lazyProtocol', () => {
  it('exposes the light fields without loading the module', () => {
    const load = vi.fn(async () => fullModule());
    const injectVariables = vi.fn((r: Request) => r);
    const connectionLifecycle = {
      connectionIdForTab: () => undefined,
      disconnect: () => undefined,
      removeConnectionForTab: () => undefined,
    };

    const entry = lazyProtocol({ ...meta, injectVariables, connectionLifecycle, load });

    expect(entry.id).toBe('fake');
    expect(entry.label).toBe('Fake');
    expect(entry.defaultRequest()).toBe(request);
    expect(entry.injectVariables).toBe(injectVariables);
    expect(entry.connectionLifecycle).toBe(connectionLifecycle);
    expect(entry.startStream).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it('loads the module on the first run and reuses it', async () => {
    const full = fullModule();
    const load = vi.fn(async () => full);
    const entry = lazyProtocol({ ...meta, load });

    await expect(entry.runRequest(request, ctx)).resolves.toBe(response);
    await expect(entry.runRequest(request, ctx)).resolves.toBe(response);

    expect(load).toHaveBeenCalledOnce();
    expect(full.runRequest).toHaveBeenCalledTimes(2);
    expect(full.runRequest).toHaveBeenCalledWith(request, ctx);
  });

  it('passes the module rejection through unchanged', async () => {
    const full = fullModule({
      runRequest: async () => {
        throw new Error('Fake protocol expects a fake request');
      },
    });
    const entry = lazyProtocol({ ...meta, load: async () => full });

    await expect(entry.runRequest(request, ctx)).rejects.toThrow(/expects a fake request/);
  });

  it('retries the import after a failed load', async () => {
    const full = fullModule();
    const load = vi
      .fn<() => Promise<ProtocolModule>>()
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValue(full);
    const entry = lazyProtocol({ ...meta, load });

    await expect(entry.runRequest(request, ctx)).rejects.toThrow('chunk failed');
    await expect(entry.runRequest(request, ctx)).resolves.toBe(response);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('forwards startStream to the loaded module when the protocol streams', async () => {
    const handle: ProtocolStreamHandle = {
      events: (async function* () {})(),
      close: async () => undefined,
    };
    const startStream = vi.fn(async () => handle);
    const entry = lazyProtocol({
      ...meta,
      streams: true,
      load: async () => fullModule({ startStream }),
    });

    await expect(entry.startStream?.({ url: 'wss://x' }, ctx)).resolves.toBe(handle);
    expect(startStream).toHaveBeenCalledWith({ url: 'wss://x' }, ctx);
  });
});
