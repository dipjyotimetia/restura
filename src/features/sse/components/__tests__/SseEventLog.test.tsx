import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SseLogEntry } from '@/features/sse/store/useSseStore';
import { SseEventLog } from '../SseEventLog';

describe('SseEventLog', () => {
  const entries: SseLogEntry[] = [
    { kind: 'system', id: 's1', message: 'Connected', timestamp: 1_700_000_000_000 },
    { kind: 'event', id: 'e1', event: 'token', data: 'hi', lastEventId: '7', timestamp: 1 },
    { kind: 'event', id: 'e2', event: 'custom', data: 'yo', timestamp: 2 },
  ];

  function renderLog(log: SseLogEntry[], over: Partial<Parameters<typeof SseEventLog>[0]> = {}) {
    const props = {
      log,
      total: log.length,
      selectedId: null,
      onSelect: vi.fn(),
      searchQuery: '',
      onSearchChange: vi.fn(),
      eventNameFilter: 'all',
      onEventNameFilterChange: vi.fn(),
      eventNames: ['token', 'custom'],
      onClearLog: vi.fn(),
      ...over,
    };
    render(<SseEventLog {...props} />);
    return props;
  }

  it('tells an empty log from one the filter hides', () => {
    renderLog([]);
    expect(screen.getByText('No events yet.')).toBeInTheDocument();
    renderLog([], { total: 3 });
    expect(screen.getByText('No events match the current filter.')).toBeInTheDocument();
  });

  it('renders system rows and event rows with and without an id', () => {
    renderLog(entries);
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('hi')).toBeInTheDocument();
    expect(screen.getByText('yo')).toBeInTheDocument();
  });

  it('selects a row by its id', () => {
    const props = renderLog(entries);
    fireEvent.click(screen.getByRole('button', { name: /custom/ }));
    expect(props.onSelect).toHaveBeenCalledWith('e2');
  });

  it('wires search, filter and clear controls', () => {
    const props = renderLog(entries);
    fireEvent.change(screen.getByLabelText('Search events'), { target: { value: 'q' } });
    expect(props.onSearchChange).toHaveBeenCalledWith('q');
    fireEvent.change(screen.getByLabelText('Filter by event name'), { target: { value: 'token' } });
    expect(props.onEventNameFilterChange).toHaveBeenCalledWith('token');
    fireEvent.click(screen.getByLabelText('Clear events'));
    expect(props.onClearLog).toHaveBeenCalledOnce();
  });
});
