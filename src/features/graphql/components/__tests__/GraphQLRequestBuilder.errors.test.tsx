import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpRequest, Response } from '@/types';

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  toastError: vi.fn(),
  connect: vi.fn(),
  announceError: vi.fn(),
}));

vi.mock('@/features/registry/useRequestRunner', () => ({
  useRequestRunner: () => ({ run: mocks.run, abort: vi.fn() }),
}));
vi.mock('@/components/shared/AriaLiveAnnouncer', async (original) => ({
  ...(await original<object>()),
  useOptionalAnnouncer: () => ({ announceError: mocks.announceError }),
}));
vi.mock('@/components/shared/CodeEditor', () => ({ default: () => null }));
vi.mock('../GraphQLBodyEditor', () => ({ default: () => <div data-testid="query-editor" /> }));
vi.mock('../GraphQLSubscriptionErrors', () => ({ GraphQLSubscriptionErrors: () => null }));
vi.mock('@/features/graphql/lib/subscriptionClient', () => ({
  GraphQLSubscriptionClient: class {
    connect = mocks.connect;
    disconnect = vi.fn();
  },
}));
vi.mock('sonner', () => ({
  toast: {
    dismiss: vi.fn(),
    error: mocks.toastError,
    info: vi.fn(),
    loading: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

import { useGraphQLErrorStore } from '@/features/graphql/store/useGraphQLErrorStore';
import { useRequestStore } from '@/store/useRequestStore';
import GraphQLRequestBuilder from '../GraphQLRequestBuilder';

function request(raw: string): HttpRequest {
  return {
    id: 'req',
    name: 'GQL',
    type: 'http',
    method: 'POST',
    url: 'https://graphql.example',
    headers: [],
    params: [],
    body: { type: 'graphql', raw, graphqlVariables: '{}' },
    auth: { type: 'none' },
  };
}

const errorBody = JSON.stringify({
  data: null,
  errors: [
    { message: 'first', locations: [{ line: 1, column: 3 }], extensions: { code: 'A' } },
    { message: 'second' },
  ],
});

function response(body: string): Response {
  return {
    id: 'resp',
    requestId: 'req',
    status: 200,
    statusText: 'OK',
    headers: {},
    body,
    size: body.length,
    time: 1,
    timestamp: 1,
  };
}

function setRequest(raw: string) {
  useRequestStore.setState({
    tabs: [{ id: 'tab-1', request: request(raw), isDirty: false }],
    activeTabId: 'tab-1',
    isLoading: false,
  });
}

describe('GraphQLRequestBuilder error routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useGraphQLErrorStore.setState({ byTab: {}, focus: null });
  });

  it('publishes errors for the sent query and announces them, as the pane shows them', async () => {
    setRequest('{ boom }');
    mocks.run.mockResolvedValueOnce({ response: response(errorBody) });
    render(<GraphQLRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Send GraphQL query' }));
    await screen.findByRole('button', { name: 'Send GraphQL query' });

    const snapshot = useGraphQLErrorStore.getState().byTab['tab-1'];
    expect(snapshot?.query).toBe('{ boom }');
    expect(snapshot?.errors.map((e) => e.message)).toEqual(['first', 'second']);
    expect(mocks.announceError).toHaveBeenCalledWith('GraphQL returned 2 errors');
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('records the substituted query the server saw, for location mapping', async () => {
    setRequest('{ user(id: "{{id}}") { boom } }');
    mocks.run.mockImplementationOnce(
      async (
        _req: unknown,
        _protocol: string,
        options: { protocolOptions: { onSentBody: (body: string) => void } }
      ) => {
        options.protocolOptions.onSentBody(
          JSON.stringify({ query: '{ user(id: "42") { boom } }', variables: {} })
        );
        return { response: response(errorBody) };
      }
    );
    render(<GraphQLRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Send GraphQL query' }));
    await screen.findByRole('button', { name: 'Send GraphQL query' });

    expect(useGraphQLErrorStore.getState().byTab['tab-1']).toMatchObject({
      query: '{ user(id: "{{id}}") { boom } }',
      sentQuery: '{ user(id: "42") { boom } }',
    });
  });

  it('clears stale errors when a later send succeeds', async () => {
    setRequest('{ ok }');
    useGraphQLErrorStore
      .getState()
      .publish('tab-1', '{ ok }', [{ index: 0, message: 'old', locations: [], path: null }]);
    mocks.run.mockResolvedValueOnce({ response: response('{"data":{"ok":true}}') });
    render(<GraphQLRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Send GraphQL query' }));
    await screen.findByRole('button', { name: 'Send GraphQL query' });

    expect(useGraphQLErrorStore.getState().byTab['tab-1']).toBeUndefined();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('replaces a stale response with an error response when the send fails', async () => {
    setRequest('{ ok }');
    useRequestStore.getState().setCurrentResponseForTab('tab-1', response('{"data":{"old":1}}'));
    mocks.run.mockRejectedValueOnce(new Error('Invalid URL'));
    render(<GraphQLRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Send GraphQL query' }));
    await screen.findByRole('button', { name: 'Send GraphQL query' });

    const current = useRequestStore.getState().tabs[0]?.response;
    expect(current).toMatchObject({ status: 0, statusText: 'Error', body: 'Invalid URL' });
    expect(mocks.announceError).toHaveBeenCalledWith('Request failed: Invalid URL');
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it.each([
    [0, 'Error', 'connect ECONNREFUSED 127.0.0.1:9', 'Request failed: Connection refused'],
    [400, 'Bad Request', errorBody, 'Request failed: 400 Bad Request'],
    [200, 'OK', errorBody, 'GraphQL returned 2 errors'],
  ])(
    'leaves a %i failure to the response pane, unless another tab is open',
    async (status, statusText, body, message) => {
      setRequest('{ ok }');
      const failed = { ...response(body), status, statusText };
      mocks.run.mockResolvedValueOnce({ response: failed });
      render(<GraphQLRequestBuilder />);
      fireEvent.click(screen.getByRole('button', { name: 'Send GraphQL query' }));
      await screen.findByRole('button', { name: 'Send GraphQL query' });
      expect(useRequestStore.getState().tabs[0]?.response).toMatchObject({ status });
      expect(mocks.announceError).toHaveBeenCalledWith(message);
      expect(mocks.toastError).not.toHaveBeenCalled();

      let answer: (value: unknown) => void = () => undefined;
      mocks.run.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      fireEvent.click(screen.getByRole('button', { name: 'Send GraphQL query' }));
      await act(async () => {
        useRequestStore.setState({ activeTabId: 'elsewhere' });
        answer({ response: failed });
      });
      expect(mocks.toastError).toHaveBeenCalledWith(message);
    }
  );

  it('publishes errors carried by subscription next payloads', () => {
    const query = 'subscription { tick }';
    setRequest(query);
    render(<GraphQLRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: /Subscribe/ }));

    const { onMessage } = mocks.connect.mock.calls[0]![0] as {
      onMessage: (m: unknown) => void;
    };
    act(() => {
      onMessage({ id: 'm1', type: 'data', timestamp: 1, payload: { data: { tick: 1 } } });
    });
    expect(useGraphQLErrorStore.getState().byTab['tab-1']).toBeUndefined();
    act(() => {
      onMessage({
        id: 'm2',
        type: 'data',
        timestamp: 2,
        payload: { data: null, errors: [{ message: 'tick failed', path: ['tick'] }] },
      });
    });
    expect(useGraphQLErrorStore.getState().byTab['tab-1']).toMatchObject({
      query,
      errors: [{ message: 'tick failed', path: ['tick'] }],
    });
  });

  it('switches to the query editor when an errors panel requests a location', () => {
    setRequest('{ a }');
    render(<GraphQLRequestBuilder />);
    fireEvent.click(screen.getByRole('tab', { name: /Headers/ }));
    expect(screen.queryByTestId('query-editor')).toBeNull();
    act(() => {
      useGraphQLErrorStore.getState().focusLocation('tab-1', { line: 1, column: 1 });
    });
    expect(screen.getByTestId('query-editor')).toBeTruthy();
  });
});
