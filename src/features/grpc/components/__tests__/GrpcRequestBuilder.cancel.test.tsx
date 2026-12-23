/**
 * UX review 2026-12-05 #4 — an in-flight unary call showed a disabled
 * "Invoking…" button, so it could not be cancelled from the UI. It must show an
 * enabled Cancel that aborts the call, and completion / failure are announced.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AriaLiveAnnouncerProvider from '@/components/shared/AriaLiveAnnouncer';
import {
  type GrpcRequest,
  type GrpcResponse,
  GrpcStatusCode,
  type ReflectionMethodInfo,
  type ReflectionServiceInfo,
} from '@/types';

const runnerMocks = vi.hoisted(() => ({ run: vi.fn(), abort: vi.fn() }));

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
  useRequestRunner: () => ({ run: runnerMocks.run, abort: runnerMocks.abort }),
}));
vi.mock('@/features/grpc/hooks/useGrpcReflection', () => ({
  useGrpcReflection: () => ({
    result: { success: true, services: [reflectionService], serverUrl: 'x', timestamp: 1 },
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

import { toast } from 'sonner';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import GrpcRequestBuilder from '../GrpcRequestBuilder';

const request: GrpcRequest = {
  id: 'req-1',
  name: 'Ping',
  type: 'grpc',
  methodType: 'unary',
  url: 'https://grpc.example.com',
  service: 'test.v1.TestService',
  method: 'Ping',
  metadata: [],
  message: '{}',
  auth: { type: 'none' },
};

function response(grpcStatus: GrpcStatusCode, grpcStatusText: string): GrpcResponse {
  return {
    id: `res-${grpcStatus}`,
    requestId: 'req-1',
    status: 200,
    statusText: 'OK',
    headers: {},
    body: '{}',
    size: 2,
    time: 12,
    timestamp: 1,
    grpcStatus,
    grpcStatusText,
  };
}

function renderBuilder() {
  return render(
    <AriaLiveAnnouncerProvider>
      <GrpcRequestBuilder />
    </AriaLiveAnnouncerProvider>
  );
}

describe('GrpcRequestBuilder — unary cancel and announcements', () => {
  beforeEach(() => {
    runnerMocks.run.mockReset();
    runnerMocks.abort.mockReset();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.info).mockClear();
    useRequestStore.setState({
      tabs: [{ id: 'tab-1', request, isDirty: false }],
      activeTabId: 'tab-1',
      isLoading: false,
    });
  });

  it('shows an enabled Cancel while a unary call is in flight, which aborts it', async () => {
    runnerMocks.run.mockReturnValue(new Promise(() => {}));
    renderBuilder();

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));

    const cancel = await screen.findByRole('button', { name: 'Cancel gRPC call' });
    expect(cancel).toBeEnabled();
    expect(cancel).toHaveTextContent('Cancel');
    fireEvent.click(cancel);
    expect(runnerMocks.abort).toHaveBeenCalledWith('tab-1');
  });

  it('announces a completed unary call', async () => {
    let settle: ((r: { response: GrpcResponse }) => void) | undefined;
    runnerMocks.run.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    renderBuilder();

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    await act(async () => settle?.({ response: response(GrpcStatusCode.OK, 'OK') }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('gRPC call OK'));
  });

  it('announces a failed unary call assertively', async () => {
    let settle: ((r: { response: GrpcResponse }) => void) | undefined;
    runnerMocks.run.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    renderBuilder();

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    await act(async () => settle?.({ response: response(GrpcStatusCode.NOT_FOUND, 'NOT_FOUND') }));

    await waitFor(() =>
      expect(screen.getAllByRole('alert').at(-1)).toHaveTextContent(
        'Error: gRPC call failed: 5 NOT_FOUND'
      )
    );
  });

  it('treats a cancelled unary call as cancelled, not failed', async () => {
    let reject: ((e: unknown) => void) | undefined;
    runnerMocks.run.mockReturnValue(new Promise((_, r) => (reject = r)));
    const historyBefore = useHistoryStore.getState().history.length;
    renderBuilder();

    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel gRPC call' }));
    await act(async () => reject?.(new DOMException('Request aborted', 'AbortError')));

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith('Request cancelled', expect.anything())
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(useRequestStore.getState().tabs[0]?.response).toBeUndefined();
    expect(useHistoryStore.getState().history.length).toBe(historyBefore);
    expect(screen.getByRole('button', { name: 'Invoke gRPC method' })).toBeEnabled();
  });
});

describe('GrpcRequestBuilder — one builder, many tabs', () => {
  const other: GrpcRequest = { ...request, id: 'req-2', name: 'Other' };
  const showTab = (id: string) => act(() => useRequestStore.setState({ activeTabId: id }));

  beforeEach(() => {
    runnerMocks.run.mockReset();
    useRequestStore.setState({
      tabs: [
        { id: 'tab-1', request, isDirty: false },
        { id: 'tab-2', request: other, isDirty: false },
      ],
      activeTabId: 'tab-1',
      isLoading: false,
    });
  });

  it('keeps a validation error on the tab it belongs to', () => {
    renderBuilder();
    const url = screen.getByRole('textbox', { name: /url/i });
    fireEvent.change(url, { target: { value: 'ftp://nope' } });
    expect(screen.getByRole('button', { name: 'Invoke gRPC method' })).toBeDisabled();

    showTab('tab-2');
    expect(screen.getByRole('button', { name: 'Invoke gRPC method' })).toBeEnabled();
    showTab('tab-1');
    expect(screen.getByRole('button', { name: 'Invoke gRPC method' })).toBeDisabled();
  });

  it("shows a stream's messages only on its own tab, and falls back from the Stream tab", async () => {
    runnerMocks.run.mockResolvedValue({
      response: { ...response(GrpcStatusCode.OK, 'OK'), messages: ['{"a":1}'] },
    });
    renderBuilder();
    fireEvent.click(screen.getByRole('button', { name: 'Invoke gRPC method' }));
    fireEvent.click(await screen.findByRole('tab', { name: /^Stream/ }));

    showTab('tab-2');
    expect(screen.queryByRole('tab', { name: /^Stream/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /^Message/ })).toHaveAttribute('aria-selected', 'true');
    showTab('tab-1');
    expect(screen.getByRole('tab', { name: /^Stream/ })).toBeInTheDocument();
  });
});
