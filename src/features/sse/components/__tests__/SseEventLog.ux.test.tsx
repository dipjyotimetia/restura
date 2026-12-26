import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SseLogEntry } from '@/features/sse/store/useSseStore';
import { formatClockTime } from '@/lib/shared/console-format';
import SseEventLog from '../SseEventLog';

const entry = (i: number): SseLogEntry => ({
  kind: 'event',
  id: `e${i}`,
  event: 'message',
  data: `payload ${i}`,
  timestamp: i,
});

function renderLog(log: SseLogEntry[], droppedCount?: number) {
  return render(
    <SseEventLog
      log={log}
      total={log.length}
      selectedId={null}
      onSelect={vi.fn()}
      searchQuery=""
      onSearchChange={vi.fn()}
      eventNameFilter="all"
      onEventNameFilterChange={vi.fn()}
      eventNames={[]}
      onClearLog={vi.fn()}
      {...(droppedCount !== undefined ? { droppedCount } : {})}
    />
  );
}

describe('SseEventLog UX', () => {
  it('shows a system message whole and cuts event data to one line', () => {
    const message = 'Stream closed: the server answered with application/json';
    renderLog([entry(1), { kind: 'system', id: 's1', message, timestamp: 2 }]);
    expect(screen.getByText(message)).not.toHaveClass('truncate');
    expect(screen.getByText('payload 1')).toHaveClass('truncate');
  });

  it('offers no Clear and no columns on an empty log (S12)', () => {
    const { unmount } = renderLog([]);
    expect(screen.queryByRole('button', { name: 'Clear events' })).toBeNull();
    expect(screen.getByText('Data')).not.toBeVisible();
    unmount();
    renderLog([entry(1)]);
    expect(screen.getByRole('button', { name: 'Clear events' })).toBeEnabled();
    expect(screen.getByText('Data')).toBeVisible();
  });

  it('exposes the timeline as a log and reports cap drops (S8, S9)', () => {
    renderLog([entry(1)], 7);
    expect(screen.getByRole('log', { name: 'SSE events' })).toBeTruthy();
    expect(screen.getByText('Showing the last 1,000 events. Older ones removed: 7.')).toBeTruthy();
  });

  it('does not yank the view to the bottom once the user scrolled up (S6)', () => {
    const { rerender } = renderLog([entry(1)]);
    const log = screen.getByRole('log', { name: 'SSE events' });
    Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 100 });
    log.scrollTop = 100;
    fireEvent.scroll(log);
    rerender(
      <SseEventLog
        log={[entry(1), entry(2)]}
        total={2}
        selectedId={null}
        onSelect={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        eventNameFilter="all"
        onEventNameFilterChange={vi.fn()}
        eventNames={[]}
        onClearLog={vi.fn()}
      />
    );
    expect(log.scrollTop).toBe(100);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeTruthy();
  });

  it('uses the shared clock format and keeps the fast log out of the live region', () => {
    renderLog([entry(1_700_000_000_456)]);
    expect(screen.getAllByText(formatClockTime(1_700_000_000_456)).length).toBeGreaterThan(0);
    expect(screen.getByRole('log', { name: 'SSE events' })).toHaveAttribute('aria-live', 'off');
  });
});
