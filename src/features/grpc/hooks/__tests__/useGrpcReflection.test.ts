import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReflectionMethodInfo, ReflectionResult, ReflectionServiceInfo } from '@/types';

const announceSuccess = vi.hoisted(() => vi.fn());
vi.mock('@/components/shared/AriaLiveAnnouncer', () => ({
  useOptionalAnnouncer: () => ({ announceSuccess }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const discoverMock = vi.fn<() => Promise<ReflectionResult>>();

vi.mock('@/features/grpc/lib/grpcReflection', () => ({
  // Constructor must be a real function (not an arrow) so `new X()` works.
  GrpcReflectionClient: vi.fn(function MockReflectionClient() {
    return { discoverServices: discoverMock };
  }),
  generateRequestTemplate: vi.fn(() => '{}'),
  reflectionCredentialsFor: vi.fn((req: { id: string }) => ({ metadata: { 'x-req': req.id } })),
}));

import { toast } from 'sonner';
import { GrpcReflectionClient } from '@/features/grpc/lib/grpcReflection';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { GrpcRequest } from '@/types';
import { useGrpcReflection } from '../useGrpcReflection';

describe('useGrpcReflection credentials (#887)', () => {
  it("passes the request's metadata/auth credentials to the reflection client", async () => {
    discoverMock.mockResolvedValueOnce({
      success: true,
      services: [],
      serverUrl: 'https://api.example.com',
      timestamp: 1,
    });
    const { result } = renderHook(() =>
      useGrpcReflection({
        url: 'https://api.example.com',
        autoDiscover: false,
        request: { id: 'req-1' } as GrpcRequest,
      })
    );
    await act(async () => {
      await result.current.discover(false);
    });
    expect(vi.mocked(GrpcReflectionClient)).toHaveBeenLastCalledWith(
      'https://api.example.com',
      undefined,
      { metadata: { 'x-req': 'req-1' } }
    );
  });

  it('G-15e: silent auto-discovery never attaches the request credentials', async () => {
    discoverMock.mockResolvedValueOnce({
      success: true,
      services: [],
      serverUrl: 'https://api.example.com',
      timestamp: 1,
    });
    vi.mocked(GrpcReflectionClient).mockClear();
    const { result } = renderHook(() =>
      useGrpcReflection({
        url: 'https://api.example.com',
        autoDiscover: false,
        request: { id: 'req-1', metadata: [], auth: { type: 'none' } } as unknown as GrpcRequest,
      })
    );
    await act(async () => {
      await result.current.discover(true);
    });
    expect(vi.mocked(GrpcReflectionClient)).toHaveBeenLastCalledWith(
      'https://api.example.com',
      undefined,
      undefined
    );
  });

  it('G-15e: silent auto-discovery is skipped when the request carries credentials', async () => {
    vi.mocked(GrpcReflectionClient).mockClear();
    const { result } = renderHook(() =>
      useGrpcReflection({
        url: 'https://api.example.com',
        autoDiscover: false,
        request: {
          id: 'req-1',
          metadata: [{ id: 'm', key: 'authorization', value: 'Bearer s3cret', enabled: true }],
          auth: { type: 'none' },
        } as unknown as GrpcRequest,
      })
    );
    await act(async () => {
      await result.current.discover(true);
    });
    expect(vi.mocked(GrpcReflectionClient)).not.toHaveBeenCalled();
  });
});

describe('useGrpcReflection endpoint scope', () => {
  it('resolves collection variables in the endpoint it contacts', async () => {
    discoverMock.mockResolvedValueOnce({
      success: true,
      services: [],
      serverUrl: 'x',
      timestamp: 1,
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'Col',
          variables: [{ id: 'cv', key: 'host', value: 'col.example.com', enabled: true }],
          items: [
            { id: 'req-1', name: 'R', type: 'request', request: { id: 'req-1' } as GrpcRequest },
          ],
        },
      ],
    });
    useRequestStore
      .getState()
      .openTab({ id: 'req-1', type: 'grpc' } as GrpcRequest, { savedRequestId: 'req-1' });
    const { result } = renderHook(() =>
      useGrpcReflection({ url: 'https://{{host}}:443', autoDiscover: false })
    );
    await act(async () => {
      await result.current.discover(true);
    });
    expect(vi.mocked(GrpcReflectionClient)).toHaveBeenLastCalledWith(
      'https://col.example.com:443',
      undefined,
      undefined
    );
  });

  it('refuses to contact the server when resolution fails', async () => {
    vi.mocked(GrpcReflectionClient).mockClear();
    const original = useEnvironmentStore.getState().resolveVariables;
    useEnvironmentStore.setState({
      resolveVariables: () => {
        throw new Error('boom');
      },
    });
    const { result } = renderHook(() =>
      useGrpcReflection({ url: 'https://{{host}}:443', autoDiscover: false })
    );
    try {
      await act(async () => {
        await result.current.discover(true);
      });
    } finally {
      useEnvironmentStore.setState({ resolveVariables: original });
    }
    expect(vi.mocked(GrpcReflectionClient)).not.toHaveBeenCalled();
    expect(result.current.result).toMatchObject({ success: false });
    expect(result.current.result?.error).toMatch(/boom/);
  });
});

const buildMethod = (overrides: Partial<ReflectionMethodInfo> = {}): ReflectionMethodInfo =>
  ({
    name: 'Greet',
    fullName: 'greet.v1.GreetService.Greet',
    inputType: '.greet.v1.GreetRequest',
    outputType: '.greet.v1.GreetResponse',
    clientStreaming: false,
    serverStreaming: false,
    ...overrides,
  }) as ReflectionMethodInfo;

const buildService = (overrides: Partial<ReflectionServiceInfo> = {}): ReflectionServiceInfo => ({
  name: 'GreetService',
  fullName: 'greet.v1.GreetService',
  methods: [buildMethod()],
  ...overrides,
});

const buildSuccessResult = (overrides: Partial<ReflectionResult> = {}): ReflectionResult => ({
  success: true,
  services: [buildService()],
  serverUrl: 'https://api.example.com',
  timestamp: 1700000000000,
  ...overrides,
});

const baseOptions = {
  url: 'https://api.example.com',
  // Disable auto-discover by default — individual tests opt in to exercise it.
  autoDiscover: false,
};

describe('useGrpcReflection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts in an idle state', () => {
    const { result } = renderHook(() => useGrpcReflection(baseOptions));

    expect(result.current.result).toBeNull();
    expect(result.current.selectedService).toBeNull();
    expect(result.current.selectedMethod).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.showSchema).toBe(false);
  });

  it('does nothing when discover() is called without a URL', async () => {
    const { result } = renderHook(() => useGrpcReflection({ ...baseOptions, url: '' }));

    await act(async () => {
      await result.current.discover(false);
    });

    expect(discoverMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('URL required', expect.any(Object));
  });

  it('does nothing (and surfaces a toast) when the URL is invalid', async () => {
    const { result } = renderHook(() => useGrpcReflection({ ...baseOptions, url: 'not a url' }));

    await act(async () => {
      await result.current.discover(false);
    });

    expect(discoverMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Invalid URL', expect.any(Object));
  });

  it('populates result + auto-selects the first service/method on success', async () => {
    const onServiceSelected = vi.fn();
    const onMethodSelected = vi.fn();
    discoverMock.mockResolvedValueOnce(buildSuccessResult());

    const { result } = renderHook(() =>
      useGrpcReflection({ ...baseOptions, onServiceSelected, onMethodSelected })
    );

    await act(async () => {
      await result.current.discover(false);
    });

    expect(result.current.result?.success).toBe(true);
    expect(result.current.selectedService?.fullName).toBe('greet.v1.GreetService');
    expect(result.current.selectedMethod?.name).toBe('Greet');
    expect(onServiceSelected).toHaveBeenCalledTimes(1);
    expect(onMethodSelected).toHaveBeenCalledTimes(1);
    expect(announceSuccess).toHaveBeenCalledWith('Services loaded');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('surfaces a warning when discovery succeeds but yields no services', async () => {
    discoverMock.mockResolvedValueOnce(buildSuccessResult({ services: [] }));

    const { result } = renderHook(() => useGrpcReflection(baseOptions));

    await act(async () => {
      await result.current.discover(false);
    });

    expect(result.current.result?.success).toBe(true);
    expect(result.current.selectedService).toBeNull();
    expect(toast.warning).toHaveBeenCalledWith('No services found', expect.any(Object));
  });

  it('records an error result when discovery fails (success: false)', async () => {
    discoverMock.mockResolvedValueOnce({
      success: false,
      services: [],
      error: 'reflection unsupported',
      serverUrl: 'https://api.example.com',
      timestamp: 1,
    });

    const { result } = renderHook(() => useGrpcReflection(baseOptions));

    await act(async () => {
      await result.current.discover(false);
    });

    expect(result.current.result?.success).toBe(false);
    expect(result.current.result?.error).toBe('reflection unsupported');
    expect(toast.error).toHaveBeenCalledWith('Services not loaded', expect.any(Object));
  });

  it('records an error result when discoverServices() throws', async () => {
    discoverMock.mockRejectedValueOnce(new Error('boom'));

    const { result } = renderHook(() => useGrpcReflection(baseOptions));

    await act(async () => {
      await result.current.discover(false);
    });

    expect(result.current.result?.success).toBe(false);
    expect(result.current.result?.error).toBe('boom');
    expect(toast.error).toHaveBeenCalledWith('Services not loaded', expect.any(Object));
  });

  it('selectService clears the previously selected method', async () => {
    discoverMock.mockResolvedValueOnce(buildSuccessResult());

    const { result } = renderHook(() => useGrpcReflection(baseOptions));

    await act(async () => {
      await result.current.discover(false);
    });
    expect(result.current.selectedMethod?.name).toBe('Greet');

    const otherService = buildService({
      fullName: 'other.v1.OtherService',
      name: 'OtherService',
      methods: [buildMethod({ name: 'Other' })],
    });

    act(() => {
      result.current.selectService(otherService);
    });

    expect(result.current.selectedService?.fullName).toBe('other.v1.OtherService');
    expect(result.current.selectedMethod).toBeNull();
  });

  it('refresh (calling discover again) replaces the previous result', async () => {
    discoverMock.mockResolvedValueOnce(buildSuccessResult());
    const { result } = renderHook(() => useGrpcReflection(baseOptions));

    await act(async () => {
      await result.current.discover(false);
    });
    expect(result.current.result?.services).toHaveLength(1);

    discoverMock.mockResolvedValueOnce(
      buildSuccessResult({
        services: [
          buildService({ fullName: 'a.A', methods: [buildMethod({ name: 'A1' })] }),
          buildService({ fullName: 'b.B', methods: [buildMethod({ name: 'B1' })] }),
        ],
      })
    );

    await act(async () => {
      await result.current.discover(false);
    });

    expect(result.current.result?.services).toHaveLength(2);
    expect(result.current.selectedService?.fullName).toBe('a.A');
  });

  it('auto-discovers (silently) after the debounce when autoDiscover is on', async () => {
    vi.useFakeTimers();
    discoverMock.mockResolvedValueOnce(buildSuccessResult());
    const { result } = renderHook(() => useGrpcReflection({ ...baseOptions, autoDiscover: true }));

    expect(discoverMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });

    expect(discoverMock).toHaveBeenCalledTimes(1);
    // Silent path should not surface the success toast.
    expect(toast.success).not.toHaveBeenCalled();
    expect(result.current.result?.success).toBe(true);
  });

  it('toggles showSchema via setShowSchema', () => {
    const { result } = renderHook(() => useGrpcReflection(baseOptions));
    expect(result.current.showSchema).toBe(false);
    act(() => {
      result.current.setShowSchema(true);
    });
    expect(result.current.showSchema).toBe(true);
  });
});

describe('useGrpcReflection stale results', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it('drops a discovery that resolves after a newer one started', async () => {
    const first = deferred<ReflectionResult>();
    const second = deferred<ReflectionResult>();
    discoverMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onServiceSelected = vi.fn();
    const { result } = renderHook(() => useGrpcReflection({ ...baseOptions, onServiceSelected }));

    let firstRun: Promise<void> = Promise.resolve();
    let secondRun: Promise<void> = Promise.resolve();
    act(() => {
      firstRun = result.current.discover(true);
    });
    act(() => {
      secondRun = result.current.discover(true);
    });
    await act(async () => {
      second.resolve(buildSuccessResult({ services: [buildService({ fullName: 'new.New' })] }));
      await secondRun;
    });
    await act(async () => {
      first.resolve(buildSuccessResult({ services: [buildService({ fullName: 'old.Old' })] }));
      await firstRun;
    });

    expect(onServiceSelected).toHaveBeenCalledTimes(1);
    expect(onServiceSelected).toHaveBeenLastCalledWith(
      expect.objectContaining({ fullName: 'new.New' }),
      true
    );
    expect(result.current.result?.services[0]?.fullName).toBe('new.New');
    expect(result.current.loading).toBe(false);
  });

  it('drops a discovery whose tab is no longer active when it resolves', async () => {
    const pending = deferred<ReflectionResult>();
    discoverMock.mockReturnValueOnce(pending.promise);
    const onServiceSelected = vi.fn();
    const onMethodSelected = vi.fn();
    const { result, rerender } = renderHook(
      ({ scopeKey }: { scopeKey: string }) =>
        useGrpcReflection({ ...baseOptions, scopeKey, onServiceSelected, onMethodSelected }),
      { initialProps: { scopeKey: 'tab-a' } }
    );

    let run: Promise<void> = Promise.resolve();
    act(() => {
      run = result.current.discover(true);
    });
    rerender({ scopeKey: 'tab-b' });
    await act(async () => {
      pending.resolve(buildSuccessResult());
      await run;
    });

    expect(onServiceSelected).not.toHaveBeenCalled();
    expect(onMethodSelected).not.toHaveBeenCalled();
    expect(result.current.result).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("shows each tab only its own discovery, and keeps it while the hook's owner is gone", async () => {
    discoverMock.mockResolvedValueOnce({
      success: false,
      services: [],
      error: 'DNS lookup failed',
      serverUrl: 'x',
      timestamp: 1,
    });
    const props = (scopeKey: string) => ({ initialProps: { scopeKey } });
    const hook = ({ scopeKey }: { scopeKey: string }) =>
      useGrpcReflection({ ...baseOptions, scopeKey });
    const { result, rerender, unmount } = renderHook(hook, props('own-b'));
    await act(async () => result.current.discover(true));
    act(() => result.current.setShowSchema(true));
    expect(result.current.result?.error).toBe('DNS lookup failed');

    rerender({ scopeKey: 'own-a' });
    expect(result.current).toMatchObject({ result: null, showSchema: false, loading: false });
    useRequestStore.setState({
      tabs: [{ id: 'own-b', request: {} as GrpcRequest, isDirty: false }],
    });
    unmount();

    const again = renderHook(hook, props('own-b'));
    expect(again.result.current.result?.error).toBe('DNS lookup failed');
    expect(again.result.current.showSchema).toBe(true);
  });

  it('drops a discovery that resolves after its owner is gone, and stops the spinner', async () => {
    const pending = deferred<ReflectionResult>();
    discoverMock.mockReturnValueOnce(pending.promise);
    const onServiceSelected = vi.fn();
    const options = { ...baseOptions, scopeKey: 'gone', onServiceSelected };
    const { result, unmount } = renderHook(() => useGrpcReflection(options));
    let run: Promise<void> = Promise.resolve();
    act(() => {
      run = result.current.discover(true);
    });
    unmount();
    await act(async () => {
      pending.resolve(buildSuccessResult());
      await run;
    });
    expect(onServiceSelected).not.toHaveBeenCalled();
    const again = renderHook(() => useGrpcReflection(options));
    expect(again.result.current).toMatchObject({ result: null, loading: false });
  });

  it('re-discovers for the now-active tab when a same-URL discovery was dropped as stale', async () => {
    vi.useFakeTimers();
    const pending = deferred<ReflectionResult>();
    discoverMock.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(buildSuccessResult());
    const onServiceSelected = vi.fn();
    const { result, rerender } = renderHook(
      ({ scopeKey }: { scopeKey: string }) =>
        useGrpcReflection({ ...baseOptions, autoDiscover: true, scopeKey, onServiceSelected }),
      { initialProps: { scopeKey: 'tab-a' } }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(discoverMock).toHaveBeenCalledTimes(1);

    // Same URL, different tab: tab A's in-flight discovery is now stale.
    rerender({ scopeKey: 'tab-b' });
    await act(async () => {
      pending.resolve(buildSuccessResult({ services: [buildService({ fullName: 'old.Old' })] }));
      await vi.advanceTimersByTimeAsync(1600);
    });

    expect(discoverMock).toHaveBeenCalledTimes(2);
    expect(result.current.result?.success).toBe(true);
    expect(onServiceSelected).toHaveBeenCalledTimes(1);
    expect(onServiceSelected).toHaveBeenLastCalledWith(
      expect.objectContaining({ fullName: 'greet.v1.GreetService' }),
      true
    );
    vi.useRealTimers();
  });
});
