import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type GrpcRequest,
  type GrpcResponse,
  GrpcStatusCode,
  type ReflectionMethodInfo,
  type ReflectionServiceInfo,
} from '@/types';

const runnerMocks = vi.hoisted(() => ({
  run: vi.fn(),
}));

const reflectionMethod: ReflectionMethodInfo = {
  name: 'Ping',
  fullName: 'test.v1.TestService.Ping',
  inputType: '.test.v1.PingRequest',
  outputType: '.test.v1.PingResponse',
  clientStreaming: false,
  serverStreaming: false,
  inputMessageSchema: { name: 'PingRequest', fullName: 'test.v1.PingRequest', fields: [] },
  outputMessageSchema: { name: 'PingResponse', fullName: 'test.v1.PingResponse', fields: [] },
};

const reflectionService: ReflectionServiceInfo = {
  name: 'TestService',
  fullName: 'test.v1.TestService',
  methods: [reflectionMethod],
};

vi.mock('@/features/registry/useRequestRunner', () => ({
  useRequestRunner: () => ({ run: runnerMocks.run, abort: vi.fn() }),
}));

vi.mock('@/features/grpc/hooks/useGrpcReflection', () => ({
  useGrpcReflection: () => ({
    result: {
      success: true,
      services: [reflectionService],
      serverUrl: 'https://grpc.example.com',
      timestamp: 1,
    },
    selectedService: reflectionService,
    selectedMethod: reflectionMethod,
    loading: false,
    showSchema: false,
    setShowSchema: vi.fn(),
    selectService: vi.fn(),
    selectMethod: vi.fn(),
    discover: vi.fn(),
  }),
}));

const panelLifecycle = vi.hoisted(() => ({ mounts: [] as string[], unmounts: [] as string[] }));

// Track the Web stream panel's lifecycle: its unmount cancels the live stream.
vi.mock('../GrpcStreamingPanel', async () => {
  const { useEffect } = await import('react');
  return {
    GrpcStreamingPanel: ({ request }: { request: GrpcRequest }) => {
      useEffect(() => {
        panelLifecycle.mounts.push(request.id);
        return () => {
          panelLifecycle.unmounts.push(request.id);
        };
      }, []);
      return <div data-testid="web-stream-panel">{request.id}</div>;
    },
  };
});

// Monaco can't load in jsdom; the editor surface is irrelevant here.
vi.mock('@/components/shared/CodeEditor', () => ({ default: () => null }));

vi.mock('sonner', () => ({
  toast: {
    dismiss: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

import type { StreamRunHooks } from '@/features/registry/types';
import { useRequestStore } from '@/store/useRequestStore';
import GrpcRequestBuilder from '../GrpcRequestBuilder';

function makeRequest(id: string, name: string): GrpcRequest {
  return {
    id,
    name,
    type: 'grpc',
    methodType: 'unary',
    url: 'https://grpc.example.com',
    service: 'test.v1.TestService',
    method: 'Ping',
    metadata: [],
    message: '{}',
    auth: { type: 'none' },
  };
}

function makeResponse(requestId: string): GrpcResponse {
  return {
    id: `response-${requestId}`,
    requestId,
    status: 200,
    statusText: 'OK',
    headers: {},
    body: '{"message":"pong"}',
    size: 18,
    time: 15,
    timestamp: Date.now(),
    grpcStatus: 0,
    grpcStatusText: 'OK',
  };
}

describe('GrpcRequestBuilder request completion routing', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    runnerMocks.run.mockReset();
    useRequestStore.setState({
      tabs: [
        { id: 'tab-origin', request: makeRequest('request-origin', 'Origin'), isDirty: false },
        { id: 'tab-other', request: makeRequest('request-other', 'Other'), isDirty: false },
      ],
      activeTabId: 'tab-origin',
      isLoading: false,
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('writes a delayed unary response to the tab that started the request', async () => {
    const response = makeResponse('request-origin');
    let resolveRun: ((result: { response: GrpcResponse; durationMs: number }) => void) | undefined;
    runnerMocks.run.mockReturnValue(
      new Promise((resolve) => {
        resolveRun = resolve;
      })
    );
    render(<GrpcRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    act(() => {
      useRequestStore.getState().switchTab('tab-other');
    });
    await act(async () => {
      resolveRun?.({ response, durationMs: 15 });
    });

    await waitFor(() => {
      const state = useRequestStore.getState();
      expect(state.tabs.find((tab) => tab.id === 'tab-origin')?.response).toEqual(response);
      expect(state.tabs.find((tab) => tab.id === 'tab-other')?.response).toBeUndefined();
    });
  });

  it('writes a delayed unary error response to the tab that started the request', async () => {
    let rejectRun: ((reason: Error) => void) | undefined;
    runnerMocks.run.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectRun = reject;
      })
    );
    render(<GrpcRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    act(() => {
      useRequestStore.getState().switchTab('tab-other');
    });
    await act(async () => {
      rejectRun?.(new Error('delayed gRPC failure'));
    });

    await waitFor(() => {
      const state = useRequestStore.getState();
      expect(state.tabs.find((tab) => tab.id === 'tab-origin')?.response).toMatchObject({
        requestId: 'request-origin',
        status: 2,
        body: expect.stringContaining('delayed gRPC failure'),
      });
      expect(state.tabs.find((tab) => tab.id === 'tab-other')?.response).toBeUndefined();
    });
  });

  it('runs a server stream through the registry runner with live hooks (#917)', async () => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-origin',
          request: { ...makeRequest('request-origin', 'Origin'), methodType: 'server-streaming' },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-origin',
    });
    const streamed: GrpcResponse = {
      ...makeResponse('request-origin'),
      body: '[{"n":1},{"n":2}]',
      messages: ['{"n":1}', '{"n":2}'],
      isStreaming: true,
    };
    runnerMocks.run.mockImplementation(
      async (
        _req: GrpcRequest,
        _protocol: string,
        options: {
          stream?: {
            onOpen?: (c: unknown) => void;
            onMessage?: (m: unknown) => void;
          };
        }
      ) => {
        options.stream?.onOpen?.({ send: vi.fn(), closeSend: vi.fn(), cancel: vi.fn() });
        options.stream?.onMessage?.({ n: 1 });
        options.stream?.onMessage?.({ n: 2 });
        return { response: streamed, durationMs: 3 };
      }
    );
    render(<GrpcRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));

    await waitFor(() => {
      const tab = useRequestStore.getState().tabs.find((t) => t.id === 'tab-origin');
      expect(tab?.response).toEqual(streamed);
    });
    expect(runnerMocks.run).toHaveBeenCalledTimes(1);
    expect(runnerMocks.run.mock.calls[0]?.[1]).toBe('grpc');
    expect(runnerMocks.run.mock.calls[0]?.[2]).toMatchObject({
      stream: { onOpen: expect.any(Function), onMessage: expect.any(Function) },
    });
    expect(await screen.findByText('Stream')).toBeInTheDocument();
    expect(useRequestStore.getState().isLoading).toBe(false);
  });
  it('ignores a cancelled stream that settles after a newer send started', async () => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-origin',
          request: { ...makeRequest('request-origin', 'Origin'), methodType: 'server-streaming' },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-origin',
    });
    type StreamOpts = { stream?: { onOpen?: (c: unknown) => void } };
    const settles: Array<(r: { response: GrpcResponse; durationMs: number }) => void> = [];
    const cancels: Array<ReturnType<typeof vi.fn>> = [];
    runnerMocks.run.mockImplementation(
      (_req: GrpcRequest, _protocol: string, options: StreamOpts) =>
        new Promise((resolve) => {
          const cancel = vi.fn();
          cancels.push(cancel);
          options.stream?.onOpen?.({ send: vi.fn(), closeSend: vi.fn(), cancel });
          settles.push(resolve);
        })
    );
    render(<GrpcRequestBuilder />);
    const cancelButton = () => screen.getAllByRole('button', { name: /Cancel/ }).at(-1) as Element;

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    await waitFor(() => expect(cancels).toHaveLength(1));
    fireEvent.click(cancelButton());
    expect(cancels[0]).toHaveBeenCalled();
    expect(useRequestStore.getState().isLoading).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    await waitFor(() => expect(cancels).toHaveLength(2));
    const stale = {
      ...makeResponse('request-origin'),
      id: 'stale',
      grpcStatus: GrpcStatusCode.CANCELLED,
    };
    await act(async () => {
      settles[0]?.({ response: stale, durationMs: 1 });
    });

    // The first run's late completion leaves the live second stream intact.
    expect(useRequestStore.getState().tabs[0]?.response).toBeNull();
    expect(useRequestStore.getState().isLoading).toBe(true);
    fireEvent.click(cancelButton());
    expect(cancels[1]).toHaveBeenCalled();

    const fresh = { ...makeResponse('request-origin'), id: 'fresh' };
    await act(async () => {
      settles[1]?.({ response: fresh, durationMs: 1 });
    });
    await waitFor(() => expect(useRequestStore.getState().tabs[0]?.response).toEqual(fresh));
  });
  it('a stream goes on while a tab of another protocol hides the builder', async () => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-hidden',
          request: {
            ...makeRequest('request-hidden', 'Hidden'),
            methodType: 'bidirectional-streaming',
          },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-hidden',
    });
    const controls = { parse: vi.fn(), send: vi.fn(), closeSend: vi.fn(), cancel: vi.fn() };
    let hooks: StreamRunHooks | undefined;
    let settle: (r: { response: GrpcResponse; durationMs: number }) => void = () => {};
    runnerMocks.run.mockImplementation(
      (_req: GrpcRequest, _protocol: string, options: { stream?: StreamRunHooks }) =>
        new Promise((resolve) => {
          hooks = options.stream;
          options.stream?.onOpen?.(controls);
          settle = resolve;
        })
    );
    const { unmount } = render(<GrpcRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    await waitFor(() => expect(hooks).toBeDefined());
    act(() => hooks?.onMessage?.({ n: 1 }));
    unmount();
    expect(controls.cancel).not.toHaveBeenCalled();
    act(() => hooks?.onMessage?.({ n: 2 }));

    // Back on the tab: the log has both messages, and the buttons still drive the stream.
    render(<GrpcRequestBuilder />);
    expect(screen.getByRole('tab', { name: /^Stream/ })).toHaveTextContent('2');
    fireEvent.click(screen.getByRole('button', { name: 'Finish sending' }));
    expect(controls.closeSend).toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: /Cancel/ }).at(-1) as Element);
    expect(controls.cancel).toHaveBeenCalledOnce();
    await act(async () =>
      settle({
        response: { ...makeResponse('request-hidden'), grpcStatus: GrpcStatusCode.CANCELLED },
        durationMs: 1,
      })
    );
    expect(useRequestStore.getState().tabs[0]?.response).toMatchObject({
      grpcStatus: GrpcStatusCode.CANCELLED,
    });
  });

  it("keeps two tabs' streams independent: B's send, cancel and A's end touch only their own tab", async () => {
    const streamTab = (tabId: string, requestId: string) => ({
      id: tabId,
      request: { ...makeRequest(requestId, tabId), methodType: 'server-streaming' as const },
      isDirty: false,
    });
    useRequestStore.setState({
      tabs: [streamTab('tab-a', 'request-a'), streamTab('tab-b', 'request-b')],
      activeTabId: 'tab-a',
    });
    type StreamOpts = { stream?: { onOpen?: (c: unknown) => void } };
    const settles: Array<(r: { response: GrpcResponse; durationMs: number }) => void> = [];
    const cancels: Array<ReturnType<typeof vi.fn>> = [];
    runnerMocks.run.mockImplementation(
      (_req: GrpcRequest, _protocol: string, options: StreamOpts) =>
        new Promise((resolve) => {
          const cancel = vi.fn();
          cancels.push(cancel);
          options.stream?.onOpen?.({ send: vi.fn(), closeSend: vi.fn(), cancel });
          settles.push(resolve);
        })
    );
    render(<GrpcRequestBuilder />);
    const loading = () => useRequestStore.getState().loadingTabIds;

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    await waitFor(() => expect(cancels).toHaveLength(1));
    act(() => useRequestStore.getState().switchTab('tab-b'));
    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    await waitFor(() => expect(cancels).toHaveLength(2));
    expect(loading()).toEqual(expect.arrayContaining(['tab-a', 'tab-b']));
    expect(cancels[0]).not.toHaveBeenCalled();

    // A's stream ends while B's is live: A's spinner clears, B's stays.
    const doneA = { ...makeResponse('request-a'), id: 'done-a' };
    await act(async () => {
      settles[0]?.({ response: doneA, durationMs: 1 });
    });
    await waitFor(() => expect(loading()).not.toContain('tab-a'));
    expect(loading()).toContain('tab-b');
    const tabA = useRequestStore.getState().tabs.find((t) => t.id === 'tab-a');
    expect(tabA?.response).toEqual(doneA);

    // Cancel on the active tab (B) cancels B's stream only.
    fireEvent.click(screen.getAllByRole('button', { name: /Cancel/ }).at(-1) as Element);
    expect(cancels[1]).toHaveBeenCalled();
    expect(cancels[0]).not.toHaveBeenCalled();
  });
});

describe('GrpcRequestBuilder Web stream panel lifetime', () => {
  beforeEach(() => {
    panelLifecycle.mounts.length = 0;
    panelLifecycle.unmounts.length = 0;
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-a',
          request: { ...makeRequest('request-a', 'A'), methodType: 'server-streaming' },
          isDirty: false,
        },
        {
          id: 'tab-b',
          request: { ...makeRequest('request-b', 'B'), methodType: 'server-streaming' },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-a',
      isLoading: false,
    });
  });

  it('keeps the panel mounted across sub-tab switches and remounts it per gRPC tab', () => {
    render(<GrpcRequestBuilder />);

    fireEvent.click(screen.getByRole('tab', { name: /Web stream/ }));
    expect(screen.getByTestId('web-stream-panel').parentElement).not.toHaveClass('hidden');

    fireEvent.click(screen.getByRole('tab', { name: /Message/ }));
    // Hidden, not unmounted: the stream keeps running and its log survives.
    expect(screen.getByTestId('web-stream-panel').parentElement).toHaveClass('hidden');
    expect(panelLifecycle.unmounts).toEqual([]);

    act(() => {
      useRequestStore.getState().switchTab('tab-b');
    });
    // A different gRPC tab gets its own panel instance (no bleed-through).
    expect(panelLifecycle.unmounts).toEqual(['request-a']);
    expect(panelLifecycle.mounts).toEqual(['request-a', 'request-b']);
  });
});
