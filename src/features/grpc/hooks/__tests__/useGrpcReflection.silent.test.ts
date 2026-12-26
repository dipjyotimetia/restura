import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GrpcRequest, ReflectionMethodInfo, ReflectionResult } from '@/types';

const announceSuccess = vi.hoisted(() => vi.fn());
vi.mock('@/components/shared/AriaLiveAnnouncer', () => ({
  useOptionalAnnouncer: () => ({ announceSuccess }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const discoverMock = vi.fn<() => Promise<ReflectionResult>>();

vi.mock('@/features/grpc/lib/grpcReflection', () => ({
  GrpcReflectionClient: vi.fn(function MockReflectionClient() {
    return { discoverServices: discoverMock };
  }),
  reflectionCredentialsFor: vi.fn(() => ({ metadata: {} })),
}));

import { toast } from 'sonner';
import { GrpcReflectionClient } from '@/features/grpc/lib/grpcReflection';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { requestCarriesCredentials, useGrpcReflection } from '../useGrpcReflection';

const method = (name: string): ReflectionMethodInfo =>
  ({
    name,
    fullName: `p.S/${name}`,
    inputType: '',
    outputType: '',
    clientStreaming: false,
    serverStreaming: false,
  }) as ReflectionMethodInfo;

const ok = (services: ReflectionResult['services']): ReflectionResult => ({
  success: true,
  services,
  serverUrl: 'https://api.example.com',
  timestamp: 1,
});

const URL = 'https://api.example.com';

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('requestCarriesCredentials', () => {
  const req = (over: Record<string, unknown>) => over as unknown as GrpcRequest;

  it('is false without a request, with no auth and with only inert metadata', () => {
    expect(requestCarriesCredentials(undefined)).toBe(false);
    expect(requestCarriesCredentials(req({ auth: { type: 'none' } }))).toBe(false);
    expect(requestCarriesCredentials(req({}))).toBe(false);
    expect(
      requestCarriesCredentials(
        req({
          metadata: [
            { key: 'x', value: 'v', enabled: false },
            { key: '   ', value: 'v', enabled: true },
          ],
        })
      )
    ).toBe(false);
  });

  it('is true for a configured auth or any enabled, named metadata', () => {
    expect(requestCarriesCredentials(req({ auth: { type: 'bearer' } }))).toBe(true);
    expect(
      requestCarriesCredentials(req({ metadata: [{ key: 'authorization', value: 't' }] }))
    ).toBe(true);
  });
});

describe('useGrpcReflection silent paths', () => {
  it('stays quiet when auto-discovery has no URL or an invalid one', async () => {
    const { result, rerender } = renderHook(
      ({ url }: { url: string | undefined }) => useGrpcReflection({ url, autoDiscover: false }),
      { initialProps: { url: undefined as string | undefined } }
    );
    await act(async () => {
      await result.current.discover(true);
    });
    rerender({ url: 'ftp://nope' });
    await act(async () => {
      await result.current.discover(true);
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(GrpcReflectionClient).not.toHaveBeenCalled();
  });

  it('shows the URL-required toast on an explicit discover with an undefined URL', async () => {
    const { result } = renderHook(() => useGrpcReflection({ url: undefined, autoDiscover: false }));
    await act(async () => {
      await result.current.discover();
    });
    expect(toast.error).toHaveBeenCalledWith('URL required', expect.any(Object));
  });

  it('does not toast "no services" on a silent discovery', async () => {
    discoverMock.mockResolvedValueOnce(ok([]));
    const { result } = renderHook(() => useGrpcReflection({ url: URL, autoDiscover: false }));
    await act(async () => {
      await result.current.discover(true);
    });
    expect(result.current.result?.success).toBe(true);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('records a silent failure without a toast, so the banner can explain it', async () => {
    discoverMock.mockResolvedValueOnce({
      success: false,
      services: [],
      error: 'x509: unknown authority',
      serverUrl: URL,
      timestamp: 1,
    });
    const { result } = renderHook(() => useGrpcReflection({ url: URL, autoDiscover: false }));
    await act(async () => {
      await result.current.discover(true);
    });
    expect(result.current.result?.error).toBe('x509: unknown authority');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('uses a fallback description when a manual failure carries no message', async () => {
    discoverMock.mockResolvedValueOnce({
      success: false,
      services: [],
      serverUrl: URL,
      timestamp: 1,
    });
    const { result } = renderHook(() => useGrpcReflection({ url: URL, autoDiscover: false }));
    await act(async () => {
      await result.current.discover(false);
    });
    expect(toast.error).toHaveBeenCalledWith('Services not loaded', {
      description: 'Could not load the services with reflection',
    });
  });

  it('records a thrown non-Error as "Unknown error occurred" without a toast when silent', async () => {
    discoverMock.mockRejectedValueOnce('weird');
    const { result } = renderHook(() => useGrpcReflection({ url: URL, autoDiscover: false }));
    await act(async () => {
      await result.current.discover(true);
    });
    expect(result.current.result?.error).toBe('Unknown error occurred');
    expect(toast.error).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });

  it('records a refused connect spec silently on the auto path', async () => {
    const original = useEnvironmentStore.getState().resolveVariables;
    useEnvironmentStore.setState({
      resolveVariables: () => {
        throw new Error('no env');
      },
    });
    const { result } = renderHook(() =>
      useGrpcReflection({ url: 'https://{{host}}', autoDiscover: false })
    );
    try {
      await act(async () => {
        await result.current.discover(true);
      });
    } finally {
      useEnvironmentStore.setState({ resolveVariables: original });
    }
    expect(result.current.result?.success).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('useGrpcReflection selection restore', () => {
  const services = [
    { name: 'A', fullName: 'p.A', methods: [method('One'), method('Two')] },
    { name: 'B', fullName: 'p.B', methods: [method('Alpha'), method('Beta')] },
  ];

  it('restores the persisted service and method when still present', async () => {
    discoverMock.mockResolvedValueOnce(ok(services));
    const { result } = renderHook(() =>
      useGrpcReflection({
        url: URL,
        autoDiscover: false,
        currentServiceName: 'p.B',
        currentMethodName: 'Beta',
      })
    );
    await act(async () => {
      await result.current.discover(false);
    });
    expect(result.current.selectedService?.fullName).toBe('p.B');
    expect(result.current.selectedMethod?.name).toBe('Beta');
  });

  it('falls back to the first method when the persisted method is gone', async () => {
    discoverMock.mockResolvedValueOnce(ok(services));
    const { result } = renderHook(() =>
      useGrpcReflection({
        url: URL,
        autoDiscover: false,
        currentServiceName: 'p.B',
        currentMethodName: 'Gone',
      })
    );
    await act(async () => {
      await result.current.discover(false);
    });
    expect(result.current.selectedMethod?.name).toBe('Alpha');
  });

  it('selects the service but no method when the service has no methods', async () => {
    discoverMock.mockResolvedValueOnce(ok([{ name: 'E', fullName: 'p.E', methods: [] }]));
    const onMethodSelected = vi.fn();
    const { result } = renderHook(() =>
      useGrpcReflection({ url: URL, autoDiscover: false, onMethodSelected })
    );
    await act(async () => {
      await result.current.discover(false);
    });
    expect(result.current.selectedService?.fullName).toBe('p.E');
    expect(result.current.selectedMethod).toBeNull();
    expect(onMethodSelected).not.toHaveBeenCalled();
  });

  it('says when the services are loaded', async () => {
    discoverMock.mockResolvedValueOnce(ok(services));
    const { result } = renderHook(() => useGrpcReflection({ url: URL, autoDiscover: false }));
    await act(async () => {
      await result.current.discover(false);
    });
    expect(announceSuccess).toHaveBeenCalledWith('Services loaded');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('selectMethod notifies the parent and tracks the choice', () => {
    const onMethodSelected = vi.fn();
    const { result } = renderHook(() =>
      useGrpcReflection({ url: URL, autoDiscover: false, onMethodSelected })
    );
    const chosen = method('Pick');
    act(() => result.current.selectMethod(chosen));
    expect(result.current.selectedMethod).toBe(chosen);
    expect(onMethodSelected).toHaveBeenCalledWith(chosen, false);
  });
});

describe('useGrpcReflection auto-discovery gating', () => {
  it('does not auto-discover without a URL or with an invalid one', async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ url }: { url: string | undefined }) => useGrpcReflection({ url, autoDiscover: true }),
      { initialProps: { url: undefined as string | undefined } }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    rerender({ url: 'not a url' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(discoverMock).not.toHaveBeenCalled();
  });

  it('does not re-fire for a URL that was already attempted', async () => {
    vi.useFakeTimers();
    discoverMock.mockResolvedValue(ok([]));
    const { result, rerender } = renderHook(
      ({ url }: { url: string }) => useGrpcReflection({ url, autoDiscover: true }),
      { initialProps: { url: URL } }
    );
    await act(async () => {
      await result.current.discover(false);
    });
    expect(discoverMock).toHaveBeenCalledTimes(1);
    rerender({ url: URL });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(discoverMock).toHaveBeenCalledTimes(1);
  });
});
