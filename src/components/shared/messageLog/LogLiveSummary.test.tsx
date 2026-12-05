import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogLiveSummary } from './LogLiveSummary';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('LogLiveSummary', () => {
  it('announces how many rows arrived, at most once per interval', () => {
    const { rerender } = render(<LogLiveSummary count={3} noun="event" intervalMs={1000} />);
    const status = screen.getByRole('status');
    act(() => vi.advanceTimersByTime(1000));
    // Rows present at mount are not announced.
    expect(status).toHaveTextContent('');

    rerender(<LogLiveSummary count={4} noun="event" intervalMs={1000} />);
    rerender(<LogLiveSummary count={15} noun="event" intervalMs={1000} />);
    expect(status).toHaveTextContent('');
    act(() => vi.advanceTimersByTime(1000));
    expect(status).toHaveTextContent('12 new events');

    rerender(<LogLiveSummary count={16} noun="event" intervalMs={1000} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(status).toHaveTextContent('1 new event');
  });

  it('stays quiet after a clear', () => {
    const { rerender } = render(<LogLiveSummary count={10} noun="message" intervalMs={1000} />);
    rerender(<LogLiveSummary count={0} noun="message" intervalMs={1000} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole('status')).toHaveTextContent('');
  });
});
