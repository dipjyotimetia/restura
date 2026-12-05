/**
 * UX review 2026-12-05 #3 — GraphQL's Auth tab rendered the configuration
 * ("Choose an authentication method…") with no type picker to choose from.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from '@/types';

vi.mock('@/features/registry/useRequestRunner', () => ({
  useRequestRunner: () => ({ run: vi.fn(), abort: vi.fn() }),
}));
vi.mock('@/components/shared/CodeEditor', () => ({ default: () => null }));
vi.mock('../GraphQLBodyEditor', () => ({ default: () => null }));

import { useRequestStore } from '@/store/useRequestStore';
import GraphQLRequestBuilder from '../GraphQLRequestBuilder';

function openGraphQL(): void {
  const request: HttpRequest = {
    id: 'gql-auth',
    name: 'Q',
    type: 'http',
    method: 'POST',
    url: 'https://graphql.example/graphql',
    headers: [],
    params: [],
    body: { type: 'graphql', raw: 'query { me { id } }', graphqlVariables: '{}' },
    auth: { type: 'none' },
  };
  useRequestStore.setState({
    tabs: [{ id: 'tab-gql-auth', request, isDirty: false }],
    activeTabId: 'tab-gql-auth',
    isLoading: false,
  });
}

describe('GraphQLRequestBuilder — Auth tab', () => {
  it('renders the auth type picker and switching type updates the request', () => {
    openGraphQL();
    render(<GraphQLRequestBuilder />);
    fireEvent.click(screen.getByRole('tab', { name: /Auth/ }));

    const picker = screen.getByRole('group', { name: 'GraphQL authentication type' });
    expect(within(picker).getByRole('button', { name: 'No Auth' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    fireEvent.click(within(picker).getByRole('button', { name: 'Bearer' }));

    const tab = useRequestStore.getState().tabs[0]!;
    expect((tab.request as HttpRequest).auth.type).toBe('bearer');
  });
});
