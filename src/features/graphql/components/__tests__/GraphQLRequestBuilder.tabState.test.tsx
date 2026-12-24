import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from '@/types';

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock('@/features/registry/useRequestRunner', () => ({
  useRequestRunner: () => ({ run: mocks.run, abort: vi.fn() }),
}));

vi.mock('@/features/graphql/lib/subscriptionClient', () => ({
  GraphQLSubscriptionClient: class {
    connect = mocks.connect;
    disconnect = mocks.disconnect;
  },
}));

vi.mock('@/components/shared/CodeEditor', () => ({ default: () => null }));
vi.mock('../GraphQLBodyEditor', () => ({ default: () => null }));
vi.mock('sonner', () => ({
  toast: { dismiss: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';
import GraphQLRequestBuilder from '../GraphQLRequestBuilder';

function req(id: string, raw: string, variables: string): HttpRequest {
  return {
    id,
    name: id,
    type: 'http',
    method: 'POST',
    url: 'https://graphql.example/graphql',
    headers: [],
    params: [],
    body: { type: 'graphql', raw, graphqlVariables: variables },
    auth: { type: 'none' },
  };
}

function seedTabs(a: HttpRequest, b: HttpRequest) {
  useRequestStore.setState({
    tabs: [
      { id: 'tab-a', request: a, isDirty: false },
      { id: 'tab-b', request: b, isDirty: false },
    ],
    activeTabId: 'tab-a',
    isLoading: false,
  });
}

// Let the persisted stores finish rehydrating so they can't overwrite seeded tabs.
beforeAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 300));
});

beforeEach(() => {
  mocks.run.mockReset();
  mocks.connect.mockReset();
  mocks.disconnect.mockReset();
  mocks.run.mockResolvedValue({
    response: { status: 200, statusText: 'OK', headers: {}, body: '{}', time: 1, size: 2 },
  });
});

describe('GraphQLRequestBuilder per-tab state', () => {
  it('sends the active tab’s variables after switching GraphQL tabs (G-1)', async () => {
    seedTabs(
      req('a', 'query Q { a }', '{"who":"tab-a"}'),
      req('b', 'query Q { a }', '{"who":"tab-b"}')
    );
    render(<GraphQLRequestBuilder />);
    await act(async () => {
      useRequestStore.setState({ activeTabId: 'tab-b' });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /send graphql/i }));
    });
    const sent = mocks.run.mock.calls[0]?.[0] as HttpRequest;
    expect(JSON.parse(sent.body.raw ?? '{}').variables).toEqual({ who: 'tab-b' });
  });

  it('puts big-integer variables on the wire verbatim (G-6)', async () => {
    seedTabs(
      req('a', 'query Q { a }', '{"id": 9007199254740993, "p": 1.0}'),
      req('b', 'query Q { a }', '{}')
    );
    render(<GraphQLRequestBuilder />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /send graphql/i }));
    });
    const sent = mocks.run.mock.calls[0]?.[0] as HttpRequest;
    expect(sent.body.raw).toContain('"variables":{"id":9007199254740993,"p":1.0}');
  });

  it.each(['POST', 'GET'] as const)(
    'sends a bare {{variable}} in the variables for the executor to resolve (%s)',
    async (method) => {
      seedTabs(
        { ...req('a', 'query Q { a }', '{"n": {{n}}, "s": "{{s}}"}'), method },
        req('b', 'query Q { a }', '{}')
      );
      render(<GraphQLRequestBuilder />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /send graphql/i }));
      });
      const sent = mocks.run.mock.calls[0]?.[0] as HttpRequest;
      const text =
        method === 'GET' ? sent.params.find((p) => p.key === 'variables')?.value : sent.body.raw;
      expect(text).toContain('{"n":{{n}},"s":"{{s}}"}');
    }
  );

  it('sends cleared variables as {}', async () => {
    seedTabs(req('a', 'query Q { a }', ''), req('b', 'query Q { a }', '{}'));
    render(<GraphQLRequestBuilder />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /send graphql/i }));
    });
    const sent = mocks.run.mock.calls[0]?.[0] as HttpRequest;
    expect(JSON.parse(sent.body.raw ?? '').variables).toEqual({});
  });

  it('disconnects the live subscription when the active tab changes and on unmount (G-2)', async () => {
    seedTabs(req('a', 'subscription S { s }', '{}'), req('b', 'query Q { a }', '{}'));
    const { unmount } = render(<GraphQLRequestBuilder />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /subscribe/i }));
    });
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    await act(async () => {
      useRequestStore.setState({ activeTabId: 'tab-b' });
    });
    expect(mocks.disconnect).toHaveBeenCalledTimes(1);

    await act(async () => {
      useRequestStore.setState({ activeTabId: 'tab-a' });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /subscribe/i }));
    });
    expect(mocks.connect).toHaveBeenCalledTimes(2);
    unmount();
    expect(mocks.disconnect).toHaveBeenCalledTimes(2);
  });

  it('substitutes {{vars}} in a subscription’s query and variables (G-4)', async () => {
    const env = useEnvironmentStore.getState();
    const spy = vi
      .spyOn(env, 'resolveVariables')
      .mockImplementation((t: string) => t.replace(/\{\{room\}\}/g, 'O"Brien'));
    seedTabs(
      req('a', 'subscription S { s(room: "{{room}}") }', '{"room":"{{room}}"}'),
      req('b', 'query Q { a }', '{}')
    );
    render(<GraphQLRequestBuilder />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /subscribe/i }));
    });
    const options = mocks.connect.mock.calls[0]?.[0] as {
      query: string;
      variables: Record<string, unknown>;
    };
    expect(options.query).toContain('O"Brien');
    expect(options.variables).toEqual({ room: 'O"Brien' });
    spy.mockRestore();
  });
});
