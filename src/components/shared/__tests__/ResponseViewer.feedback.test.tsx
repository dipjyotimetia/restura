import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCancelledSendStore } from '@/components/shared/lib/cancelledSends';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest, Response } from '@/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/shared/lazyComponent', () => ({
  lazyComponent: () => () => <div data-testid="lazy-component" />,
}));
vi.mock('@/features/ai/components/AiActionsMenu', () => ({ AiActionsMenu: () => null }));

import ResponseViewer from '../ResponseViewer';

const request: HttpRequest = {
  id: 'req',
  name: 'R',
  type: 'http',
  method: 'GET',
  url: 'http://localhost:9',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

const okResponse: Response = {
  id: 'resp-ok',
  requestId: request.id,
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  body: '{"a":1}',
  size: 7,
  time: 5,
  timestamp: 1,
};

function show(response: Response | undefined) {
  act(() => {
    useRequestStore.setState({
      tabs: [{ id: 'tab', request, ...(response ? { response } : {}), isDirty: false }],
      activeTabId: 'tab',
      isLoading: false,
    });
  });
}

describe('ResponseViewer feedback states', () => {
  beforeEach(() => {
    useCancelledSendStore.setState({ byTab: {} });
  });

  it('labels a failed request with its classified error in a danger pill, not a grey 0', () => {
    show({
      ...okResponse,
      id: 'resp-fail',
      status: 0,
      statusText: 'Error',
      headers: {},
      body: 'Request failed: connect ECONNREFUSED 127.0.0.1:9',
    });
    render(<ResponseViewer />);
    const pill = screen.getByTestId('status-pill');
    expect(pill.textContent).toMatchInlineSnapshot(`"●Connection refused"`);
    expect(pill).toHaveAttribute('data-tone', 'danger');
  });

  it('says a cancel kept the previous response on screen', () => {
    show(okResponse);
    act(() =>
      useCancelledSendStore.getState().mark('tab', { elapsedMs: 1234, responseId: 'resp-ok' })
    );
    render(<ResponseViewer />);
    expect(
      screen.getByText('Cancelled after 1.2s — showing previous response')
    ).toBeInTheDocument();
  });

  it('shows a cancelled empty state when there was no previous response', () => {
    show(undefined);
    act(() => useCancelledSendStore.getState().mark('tab', { elapsedMs: 800 }));
    render(<ResponseViewer />);
    expect(screen.getByText('Request cancelled after 0.8s')).toBeInTheDocument();
    expect(screen.queryByText('Send a request to see the response')).toBeNull();
  });

  it('drops a stale cancel notice once a newer response arrives', () => {
    show({ ...okResponse, id: 'resp-new' });
    act(() =>
      useCancelledSendStore.getState().mark('tab', { elapsedMs: 1234, responseId: 'resp-ok' })
    );
    render(<ResponseViewer />);
    expect(screen.queryByText(/Cancelled after/)).toBeNull();
  });

  it('marks the loading skeleton as a status for assistive tech', () => {
    act(() => {
      useRequestStore.setState({
        tabs: [{ id: 'tab', request, isDirty: false }],
        activeTabId: 'tab',
        isLoading: true,
      });
    });
    render(<ResponseViewer />);
    expect(screen.getByRole('status', { name: 'Waiting for response' })).toBeInTheDocument();
  });
});
