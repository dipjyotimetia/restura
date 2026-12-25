import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { GrpcRequest, GrpcResponse } from '@/types';
import { useGrpcViolationFocus } from '../../lib/grpcViolationFocus';
import { GrpcResponsePanel } from '../GrpcResponsePanel';

vi.mock('@/components/shared/CodeEditor', () => ({
  default: ({ value }: { value: string }) => <pre data-testid="editor">{value}</pre>,
}));

const response: GrpcResponse = {
  id: 'res',
  requestId: 'req',
  status: 0,
  statusText: 'OK',
  headers: { 'content-type': 'application/grpc', 'x-request-id': 'abc' },
  body: '{"message":"hi"}',
  size: 16,
  time: 12,
  timestamp: 0,
  grpcStatus: 0,
  grpcStatusText: '',
  trailers: { 'grpc-status': '0' },
};

describe('GrpcResponsePanel', () => {
  beforeEach(() => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab',
          request: { id: 'req', name: 'Echo', type: 'grpc' } as GrpcRequest,
          response,
        },
      ] as never,
      activeTabId: 'tab',
    });
  });

  it('shows the body with JSON tools and leading metadata in its own tab', async () => {
    render(<GrpcResponsePanel />);
    expect(await screen.findByTestId('editor')).toHaveTextContent('"message": "hi"');
    expect(screen.getByRole('button', { name: 'Copy result' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /Headers/ }));
    expect(screen.getByText('x-request-id')).toBeInTheDocument();
    expect(screen.getByText('abc')).toBeInTheDocument();
  });

  const show = (extra: Partial<GrpcResponse>) => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab',
          request: { id: 'req', name: 'Echo', type: 'grpc' } as GrpcRequest,
          response: { ...response, ...extra },
        },
      ] as never,
      activeTabId: 'tab',
    });
    render(<GrpcResponsePanel />);
  };

  it('lists every trailer and the server message of a failed call', async () => {
    const trailers = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`x-trail-${i}`, `value-${i}`])
    );
    show({
      grpcStatus: 5,
      grpcStatusText: 'NOT_FOUND',
      body: '{"error":"order o9 not found"}',
      trailers,
    });
    await userEvent.click(screen.getByRole('tab', { name: /Trailers/ }));
    expect(screen.getByText('order o9 not found')).toBeInTheDocument();
    for (let i = 0; i < 9; i++) expect(screen.getByText(`value-${i}`)).toBeInTheDocument();
  });

  it.each<[Partial<GrpcResponse>, string, string, string]>([
    [{ grpcStatusText: 'done' }, 'OK', '0 (OK)', 'done'],
    [{ grpcStatusText: '' }, 'OK', '0 (OK)', '—'],
    [{ grpcStatus: 42 as never, body: '' }, 'ERR', '42 (?)', 'Unknown error'],
    [{ grpcStatus: undefined, grpcStatusText: 'no answer', body: '' }, '—', '—', 'no answer'],
  ])('reads the status %j as %s', async (extra, pill, status, message) => {
    show({ ...extra, trailers: undefined });
    expect(screen.getAllByText(pill).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('tab', { name: /Trailers/ }));
    const value = (name: string) => screen.getByText(name).nextElementSibling;
    expect(value('grpc-status')).toHaveTextContent(status);
    expect(value('grpc-message')).toHaveTextContent(message);
    // Only what the server sent is listed.
    expect(screen.queryByText('content-type')).toBeNull();
  });

  it('says that a body is empty and that a call is still out', () => {
    show({ body: '' });
    expect(screen.getByText('The response has no body.')).toBeInTheDocument();
    expect(screen.queryByText('Messages')).toBeNull();
    act(() => {
      const [tab] = useRequestStore.getState().tabs;
      useRequestStore.setState({ tabs: [{ ...tab, response: null }] as never });
    });
    expect(screen.getByText('Invoke a method to see the response')).toBeInTheDocument();
    act(() => useRequestStore.setState({ isLoading: true }));
    expect(screen.getByText('Waiting for response…')).toBeInTheDocument();
    act(() => useRequestStore.setState({ isLoading: false }));
  });

  it('lists streamed frames in order, an empty one as null, and the encoding in Trailers', async () => {
    show({ body: '', messages: ['{"n":1}', ''], trailers: { 'grpc-encoding': 'gzip' } });
    const text = (await screen.findByTestId('editor')).textContent ?? '';
    expect(JSON.parse(text)).toEqual([{ n: 1 }, null]);
    await userEvent.click(screen.getByRole('tab', { name: /Trailers\s*1/ }));
    expect(screen.getByText('grpc-encoding').nextElementSibling).toHaveTextContent('gzip');
  });

  it('says so when the response has no headers', async () => {
    show({ headers: {} });
    await userEvent.click(screen.getByRole('tab', { name: /Headers/ }));
    expect(screen.getByText('The response has no headers.')).toBeInTheDocument();
  });

  it('has no Error details tab when the response carries none', () => {
    render(<GrpcResponsePanel />);
    expect(screen.queryByRole('tab', { name: /Error details/ })).not.toBeInTheDocument();
  });

  it('renders decoded rich error details, unknown Any as raw base64 (#883)', async () => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab',
          request: { id: 'req', name: 'Echo', type: 'grpc' } as GrpcRequest,
          response: {
            ...response,
            grpcStatus: 3,
            grpcStatusText: 'INVALID_ARGUMENT',
            statusDetails: [
              {
                type: 'google.rpc.BadRequest',
                value: { fieldViolations: [{ field: 'user.email', description: 'invalid' }] },
              },
              { type: 'acme.v1.Custom', raw: 'AQI=', debug: { hint: 'x' } },
            ],
          },
        },
      ] as never,
      activeTabId: 'tab',
    });
    render(<GrpcResponsePanel />);
    await userEvent.click(screen.getByRole('tab', { name: /Error details/ }));
    const list = screen.getByRole('list', { name: 'Error details' });
    expect(list).toHaveTextContent('BadRequest');
    expect(list).toHaveTextContent('"field": "user.email"');
    expect(list).toHaveTextContent('acme.v1.Custom');
    expect(list).toHaveTextContent('AQI=');
    expect(list).toHaveTextContent('"hint": "x"');
  });

  it('lists BadRequest field violations and posts a jump request on click (#941)', async () => {
    useGrpcViolationFocus.setState({ pending: null });
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab',
          request: { id: 'req', name: 'Echo', type: 'grpc' } as GrpcRequest,
          response: {
            ...response,
            grpcStatus: 3,
            statusDetails: [
              {
                type: 'google.rpc.BadRequest',
                value: {
                  fieldViolations: [
                    { field: 'a', description: 'first' },
                    { field: 'b.c[0]', description: 'second', reason: 'TOO_LONG' },
                  ],
                },
              },
            ],
          },
        },
      ] as never,
      activeTabId: 'tab',
    });
    render(<GrpcResponsePanel />);
    await userEvent.click(screen.getByRole('tab', { name: /Error details/ }));
    const section = screen.getByRole('region', { name: 'Field violations' });
    expect(section).toHaveTextContent('TOO_LONG');
    await userEvent.click(screen.getByRole('button', { name: /b\.c\[0\]\s*second/ }));
    expect(useGrpcViolationFocus.getState().pending).toMatchObject({ tabId: 'tab', index: 1 });
  });

  it('counts dropped stream messages in Messages and says how many were evicted', () => {
    const streamed = (droppedMessages: number) =>
      useRequestStore.setState({
        tabs: [
          {
            id: 'tab',
            request: { id: 'req', name: 'Watch', type: 'grpc' } as GrpcRequest,
            response: { ...response, messages: ['{"n":1}', '{"n":2}'], droppedMessages },
          },
        ] as never,
        activeTabId: 'tab',
      });
    streamed(1);
    const { unmount } = render(<GrpcResponsePanel />);
    expect(screen.getByText('Messages').parentElement).toHaveTextContent('3');
    expect(screen.getByRole('status')).toHaveTextContent('1 message dropped');
    unmount();

    streamed(1500);
    render(<GrpcResponsePanel />);
    expect(screen.getByRole('status')).toHaveTextContent(
      `${(1500).toLocaleString()} messages dropped`
    );
  });
});
