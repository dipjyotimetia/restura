import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionProvider } from '@/components/ui/motion';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest, RequestTab, Response } from '@/types';

vi.mock('@/components/shared/CodeEditor', () => ({
  default: () => <div data-testid="code-editor" />,
}));

vi.mock('@/lib/shared/lazyComponent', () => ({
  lazyComponent: () => () => <div data-testid="lazy-component" />,
}));

vi.mock('@/features/ai/components/AiActionsMenu', () => ({
  AiActionsMenu: () => null,
}));

import ResponseViewer from '../ResponseViewer';

const request = (id: string): HttpRequest => ({
  id,
  name: id,
  type: 'http',
  method: 'GET',
  url: `https://example.test/${id}`,
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
});

const response = (id: string, status: number): Response => ({
  id,
  requestId: id,
  status,
  statusText: status === 200 ? 'OK' : 'Created',
  headers: { 'content-type': 'application/json' },
  body: '{"ok":true}',
  size: 11,
  time: 5,
  timestamp: 1,
});

const tab = (id: string, res: Response | null): RequestTab => ({
  id,
  request: request(id),
  response: res,
  isDirty: false,
});

const switchTo = (id: string) => act(() => useRequestStore.setState({ activeTabId: id }));

// Rendered inside the real MotionProvider so the motion gate is exercised.
const renderViewer = () =>
  render(
    <MotionProvider>
      <ResponseViewer />
    </MotionProvider>
  );

describe('ResponseViewer per request tab', () => {
  beforeEach(() => {
    useRequestStore.setState({
      tabs: [tab('a', response('res-a', 200)), tab('b', response('res-b', 201)), tab('c', null)],
      activeTabId: 'a',
      isLoading: false,
    });
  });

  it('does not carry the selected response sub-tab into another request tab', () => {
    renderViewer();
    fireEvent.click(screen.getByRole('tab', { name: 'Timeline' }));
    expect(screen.getByRole('tab', { name: 'Timeline', selected: true })).toBeInTheDocument();

    switchTo('b');
    expect(screen.getByRole('tab', { name: /Body/, selected: true })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Timeline', selected: false })).toBeInTheDocument();
  });

  it("shows only the active tab's response, with no exit hold on the previous one", () => {
    renderViewer();
    // One status pill per mounted response pane: an exit hold would leave two.
    const pills = () => screen.queryAllByTestId('status-pill').map((el) => el.textContent);
    expect(pills()).toEqual([expect.stringContaining('200')]);

    switchTo('b');
    expect(pills()).toEqual([expect.stringContaining('201')]);

    // A tab with no response shows the empty state at once, not the old 201.
    switchTo('c');
    expect(pills()).toEqual([]);
    expect(screen.getByText(/Send a request to see the response/i)).toBeInTheDocument();
  });

  it('replaces the old response as soon as a new one lands in the same tab', () => {
    renderViewer();
    act(() =>
      useRequestStore.setState((s) => ({
        tabs: s.tabs.map((t) => (t.id === 'a' ? { ...t, response: response('res-a2', 500) } : t)),
      }))
    );
    const pills = screen.queryAllByTestId('status-pill').map((el) => el.textContent);
    expect(pills).toEqual([expect.stringContaining('500')]);
  });

  it('never mounts the response hidden, and fades only a response that lands in place', () => {
    renderViewer();
    const pane = () => screen.getByTestId('response-pane');
    // Visible from the first render: no JS-driven opacity 0 waiting on a frame.
    expect(pane().style.opacity).not.toBe('0');
    expect(pane()).not.toHaveClass('animate-sp-fade-in');

    // A tab switch shows that tab's response at once, with no fade replay.
    switchTo('b');
    expect(pane().style.opacity).not.toBe('0');
    expect(pane()).not.toHaveClass('animate-sp-fade-in');

    // A send landing in the open pane gets the short CSS fade (resting opacity 1).
    act(() =>
      useRequestStore.setState((s) => ({
        tabs: s.tabs.map((t) => (t.id === 'b' ? { ...t, response: response('res-b2', 500) } : t)),
      }))
    );
    expect(pane().style.opacity).not.toBe('0');
    expect(pane()).toHaveClass('animate-sp-fade-in');
  });
});
