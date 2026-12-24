import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import { useUiStore } from '@/store/useUiStore';
import { InFlightBar } from './InFlightBar';

describe('InFlightBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-1',
          isDirty: false,
          request: {
            id: 'r',
            name: 'r',
            type: 'http',
            method: 'GET',
            url: '',
            headers: [],
            params: [],
            body: { type: 'none' },
            auth: { type: 'none' },
          },
        },
      ],
      activeTabId: 'tab-1',
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    useUiStore.setState({ inFlightByTab: {} });
  });

  it('ticks the elapsed time and cancels the request in flight on this tab', () => {
    const cancel = vi.fn();
    useUiStore.getState().setInFlight({ tabId: 'tab-1', startedAt: Date.now(), cancel });
    render(<InFlightBar />);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(screen.getByText(/Waiting for response/)).toHaveTextContent('1.50s');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('stays hidden when nothing is in flight or it belongs to another tab', () => {
    const { container, rerender } = render(<InFlightBar />);
    expect(container).toBeEmptyDOMElement();
    act(() => {
      useUiStore.getState().setInFlight({ tabId: 'other', startedAt: Date.now(), cancel: vi.fn() });
    });
    rerender(<InFlightBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps each tab's timer when two tabs are in flight at once", () => {
    const cancelA = vi.fn();
    const ui = useUiStore.getState();
    ui.setInFlight({ tabId: 'tab-1', startedAt: Date.now(), cancel: cancelA });
    // A second tab starts its own request; tab-1's entry must survive.
    ui.setInFlight({ tabId: 'tab-2', startedAt: Date.now(), cancel: vi.fn() });
    render(<InFlightBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancelA).toHaveBeenCalledOnce();
    // Clearing tab-2 leaves tab-1 alone.
    act(() => {
      useUiStore.getState().clearInFlight('tab-2');
    });
    expect(screen.getByText(/Waiting for response/)).toBeInTheDocument();
  });

  it('follows a download from the save dialog to the last byte', () => {
    const ui = useUiStore.getState();
    ui.setInFlight({ tabId: 'tab-1', startedAt: Date.now(), cancel: vi.fn() });
    render(<InFlightBar />);
    act(() => ui.setDownloadProgress('tab-1', { phase: 'choosing', received: 0 }));
    expect(screen.getByText(/Choose where to save the response/)).toBeInTheDocument();
    act(() => ui.setDownloadProgress('tab-1', { phase: 'saving', received: 1024 * 1024 }));
    expect(screen.getByText('1 MB')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
    act(() =>
      ui.setDownloadProgress('tab-1', { phase: 'saving', received: 1048576, total: 4194304 })
    );
    expect(screen.getByText('1 MB of 4 MB')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Download progress' })).toHaveValue(1048576);
    // Progress that arrives after the send is over starts nothing.
    act(() => ui.clearInFlight('tab-1'));
    act(() => ui.setDownloadProgress('tab-1', { phase: 'saving', received: 1 }));
    expect(useUiStore.getState().inFlightByTab).toEqual({});
  });
});
