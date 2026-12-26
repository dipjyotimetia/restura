import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from '@/types';
import type { LoadProgress } from '../../lib/loadTestRunner';
import { LoadTestDialog } from '../LoadTestDialog';

const hook = vi.hoisted(() => ({
  running: false,
  progress: null as LoadProgress | null,
  start: vi.fn(),
  stop: vi.fn(),
}));
vi.mock('../../hooks/useLoadTest', () => ({ useLoadTest: () => hook }));

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

const request: HttpRequest = {
  id: 'r',
  name: 'Ping',
  type: 'http',
  method: 'POST',
  url: 'https://example.com/ping',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

const failures = () => screen.getByText(/^Failed/).nextElementSibling;

const sample = (timeMs: number, ok = true) => ({ timeMs, status: ok ? 200 : 500, ok });

describe('LoadTestDialog progress', () => {
  beforeEach(() => {
    hook.running = false;
    hook.progress = null;
    hook.start.mockReset();
    hook.stop.mockReset();
    platform.electron = false;
  });

  it('shows "No request" and disables Run without a request', () => {
    render(<LoadTestDialog request={null} open onClose={vi.fn()} />);
    expect(screen.getByText('No request')).toBeTruthy();
    const run = screen.getByRole('button', { name: /Run/ }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    fireEvent.click(run);
    expect(hook.start).not.toHaveBeenCalled();
  });

  it('warns about browser connection limits on web only', () => {
    const { unmount } = render(<LoadTestDialog request={request} open onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'About Concurrency' }));
    expect(screen.getAllByText(/Browsers allow about 6 per server/).length).toBeGreaterThan(0);
    expect(screen.getByText('POST')).toBeTruthy();
    expect(screen.getByText('https://example.com/ping')).toBeTruthy();
    unmount();
    platform.electron = true;
    render(<LoadTestDialog request={request} open onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'About Concurrency' }));
    expect(screen.getAllByText(/run at the same time/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Browsers allow/)).toBeNull();
  });

  it('floors invalid input to 1 and clears the cap notice once back in range', () => {
    render(<LoadTestDialog request={request} open onClose={vi.fn()} />);
    const total = screen.getByRole('spinbutton', { name: 'Total requests' }) as HTMLInputElement;
    const concurrency = screen.getByRole('spinbutton', { name: 'Concurrency' }) as HTMLInputElement;
    fireEvent.change(total, { target: { value: '999999' } });
    expect(total).toHaveAccessibleDescription('Capped at 100,000 requests.');
    expect(screen.getByRole('status')).toBeTruthy();
    fireEvent.change(total, { target: { value: '0' } });
    fireEvent.blur(total);
    expect(total.value).toBe('1');
    expect(total).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.change(concurrency, { target: { value: '-4' } });
    fireEvent.blur(concurrency);
    expect(concurrency.value).toBe('1');
    fireEvent.change(concurrency, { target: { value: '7.9' } });
    fireEvent.blur(concurrency);
    expect(concurrency.value).toBe('7');
    fireEvent.click(screen.getByRole('button', { name: /Run/ }));
    expect(hook.start).toHaveBeenCalledWith(request, { iterations: 1, concurrency: 7 });
  });

  it('offers Stop and locks inputs while running', () => {
    hook.running = true;
    hook.progress = { samples: [], completed: 0, total: 10, elapsedMs: 0, done: false };
    render(<LoadTestDialog request={request} open onClose={vi.fn()} />);
    expect(
      (screen.getByRole('spinbutton', { name: 'Total requests' }) as HTMLInputElement).disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    expect(hook.stop).toHaveBeenCalled();
    expect(screen.getByText('0 of 10 requests')).toBeTruthy();
    expect(screen.getByText('0.0')).toBeTruthy();
  });

  it('renders throughput, latency and failures', () => {
    hook.progress = {
      samples: [sample(10), sample(20), sample(30), sample(40), sample(5, false)],
      completed: 5,
      total: 5,
      elapsedMs: 2000,
      done: true,
    };
    render(<LoadTestDialog request={request} open onClose={vi.fn()} />);
    expect(screen.getByText('5 of 5 requests')).toBeTruthy();
    expect(screen.getByText('Done')).toBeTruthy();
    expect(screen.getByText('2.5')).toBeTruthy();
    expect(screen.getByText('Req/s')).toBeTruthy();
    const latency = screen.getByRole('table', { name: 'Latency (ms)' });
    expect(
      within(latency)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent)
    ).toEqual(['Min', 'Mean', 'p50', 'p90', 'p95', 'p99', 'Max']);
    const cells = within(latency)
      .getAllByRole('cell')
      .map((cell) => cell.textContent);
    expect([cells[0], cells[1], cells[6]]).toEqual(['10', '25', '40']);
    expect(failures()).toHaveTextContent('1');
  });

  it('counts failures and says when a run was stopped', () => {
    hook.progress = {
      samples: [sample(1, false), sample(2, false)],
      completed: 2,
      total: 4,
      elapsedMs: 1000,
      done: true,
    };
    render(<LoadTestDialog request={{ ...request, name: '' }} open onClose={vi.fn()} />);
    expect(failures()).toHaveTextContent('2');
    expect(screen.getByText('2 of 4 requests')).toBeTruthy();
    expect(screen.getByText('Stopped')).toBeTruthy();
  });

  it('measures no latency when nothing succeeded', () => {
    hook.progress = {
      samples: [sample(0, false)],
      completed: 1,
      total: 4,
      elapsedMs: 1000,
      done: true,
    };
    render(<LoadTestDialog request={request} open onClose={vi.fn()} />);
    expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(Array(7).fill('–'));
  });

  it('can be cleared and retyped without the minimum getting in the way', () => {
    render(<LoadTestDialog request={request} open onClose={vi.fn()} />);
    const total = screen.getByRole('spinbutton', { name: 'Total requests' }) as HTMLInputElement;
    fireEvent.change(total, { target: { value: '40' } });
    fireEvent.change(total, { target: { value: '' } });
    expect(total.value).toBe('');
    // Left empty, the last number comes back.
    fireEvent.blur(total);
    expect(total.value).toBe('40');
  });

  it('starts from the numbers of the run being repeated', () => {
    render(
      <LoadTestDialog
        request={request}
        open
        onClose={vi.fn()}
        setup={{ iterations: 25, concurrency: 3 }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Run/ }));
    expect(hook.start).toHaveBeenCalledWith(request, { iterations: 25, concurrency: 3 });
  });

  it('says when its own limit holds the run back, not the server', () => {
    hook.running = true;
    hook.progress = {
      samples: [sample(10)],
      completed: 1,
      total: 3,
      elapsedMs: 100,
      done: false,
      throttled: true,
    };
    render(<LoadTestDialog request={request} open onClose={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toMatch(/own request limit is reached/);
    expect(screen.queryByText(/^Failed/)).toBeNull();
  });

  it('asks before a close stops the run', () => {
    hook.running = true;
    const onClose = vi.fn();
    const { rerender } = render(<LoadTestDialog request={request} open onClose={onClose} />);
    act(() => screen.getByRole('button', { name: 'Stop' }).focus());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(hook.stop).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Stop and close' }));
    expect(hook.stop).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();

    // Once the run is over the question goes away.
    hook.running = false;
    rerender(<LoadTestDialog request={request} open onClose={onClose} />);
    expect(screen.queryByRole('button', { name: 'Stop and close' })).toBeNull();
  });

  it('closes via the dialog', () => {
    const onClose = vi.fn();
    render(<LoadTestDialog request={request} open onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
