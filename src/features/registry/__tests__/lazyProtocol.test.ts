import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from '@/types';

const offerReload = vi.hoisted(() => vi.fn());
vi.mock('../staleChunk', async (orig) => ({
  ...(await orig<typeof import('../staleChunk')>()),
  offerReloadForStaleChunk: offerReload,
}));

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
    const entry = lazyProtocol({ ...meta, load, retries: 0 });

    await expect(entry.runRequest(request, ctx)).rejects.toThrow('chunk failed');
    await expect(entry.runRequest(request, ctx)).resolves.toBe(response);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('retries a failed import with backoff within one run', async () => {
    const full = fullModule();
    const load = vi
      .fn<() => Promise<ProtocolModule>>()
      .mockRejectedValueOnce(new Error('flaky'))
      .mockRejectedValueOnce(new Error('flaky'))
      .mockResolvedValue(full);
    const entry = lazyProtocol({ ...meta, load, retries: 2, retryDelayMs: 0 });

    await expect(entry.runRequest(request, ctx)).resolves.toBe(response);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('rejects as soon as the run is aborted while the module loads', async () => {
    let finish: (module: ProtocolModule) => void = () => {};
    const full = fullModule();
    const load = vi.fn(() => new Promise<ProtocolModule>((resolve) => (finish = resolve)));
    const entry = lazyProtocol({ ...meta, load });
    const controller = new AbortController();

    const run = entry.runRequest(request, { ...ctx, signal: controller.signal });
    controller.abort();

    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(full.runRequest).not.toHaveBeenCalled();
    // The load carries on and serves the next run.
    finish(full);
    await expect(entry.runRequest(request, ctx)).resolves.toBe(response);
    expect(load).toHaveBeenCalledOnce();
  });

  it('rejects without loading when the run is already aborted', async () => {
    const load = vi.fn(async () => fullModule());
    const entry = lazyProtocol({ ...meta, load });
    const controller = new AbortController();
    controller.abort();

    await expect(
      entry.runRequest(request, { ...ctx, signal: controller.signal })
    ).rejects.toBeDefined();
    expect(load).not.toHaveBeenCalled();
  });

  it('offers a reload when the chunk is gone after a deploy', async () => {
    offerReload.mockClear();
    const load = vi.fn(async (): Promise<ProtocolModule> => {
      throw new TypeError('Failed to fetch dynamically imported module: /assets/grpc-old.js');
    });
    const entry = lazyProtocol({ ...meta, load, retries: 1, retryDelayMs: 0 });

    await expect(entry.runRequest(request, ctx)).rejects.toThrow(/dynamically imported module/);
    expect(load).toHaveBeenCalledTimes(2);
    expect(offerReload).toHaveBeenCalledOnce();
  });

  it('does not offer a reload for other load failures', async () => {
    offerReload.mockClear();
    const entry = lazyProtocol({
      ...meta,
      retries: 0,
      load: async () => {
        throw new Error('boom');
      },
    });

    await expect(entry.runRequest(request, ctx)).rejects.toThrow('boom');
    expect(offerReload).not.toHaveBeenCalled();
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
