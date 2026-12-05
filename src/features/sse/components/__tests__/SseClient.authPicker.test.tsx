/**
 * UX review 2026-12-05 #3 — SSE's options pane rendered the auth configuration
 * ("Choose an authentication method…") with no type picker to choose from.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SseRequest } from '@/types';

vi.mock('@/features/sse/lib/sseManager', () => ({
  sseManager: { connect: vi.fn(), disconnect: vi.fn() },
}));

import SseClient from '@/features/sse/components/SseClient';
import { useSseStore } from '@/features/sse/store/useSseStore';
import { useRequestStore } from '@/store/useRequestStore';

describe('SseClient — auth picker', () => {
  beforeEach(async () => {
    await useSseStore.persist.rehydrate();
    await useRequestStore.persist.rehydrate();
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    useSseStore.setState({
      connections: {},
      summaries: {},
      activeConnectionId: null,
      connectionByTabId: {},
      searchQuery: '',
    });
  });

  it('offers the header-based auth types and applies the choice', async () => {
    const user = userEvent.setup();
    const req: SseRequest = {
      id: 'sse-auth',
      name: 'Stream',
      type: 'sse',
      url: 'https://stream.example.com/events',
      headers: [],
      params: [],
      auth: { type: 'none' },
    };
    useRequestStore.getState().openTab(req);
    render(<SseClient />);
    await user.click(screen.getByRole('button', { name: /Options/ }));

    const picker = screen.getByRole('group', { name: 'SSE authentication type' });
    const options = within(picker)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(options).toEqual(['No Auth', 'Bearer', 'Basic', 'API Key', 'OAuth 2.0']);
    await user.click(within(picker).getByRole('button', { name: 'Bearer' }));

    const active = useRequestStore.getState().tabs.at(-1)!;
    expect((active.request as SseRequest).auth.type).toBe('bearer');
  });
});
