import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ cancel: vi.fn(), info: vi.fn(), desktop: true }));
vi.mock('sonner', () => ({ toast: { info: h.info } }));
vi.mock('@/lib/shared/platform', () => ({
  getElectronAPI: () => (h.desktop ? { git: { cancel: h.cancel } } : null),
}));

import { asNetworkOp } from '@/store/lib/gitNetworkOps';
import { GitWaiting } from '../GitWaiting';

/** Start an operation that ends when the returned function is called. */
function start(dir: string | null, op: 'Sync' | 'Fetch' = 'Sync') {
  let finish: () => void = () => undefined;
  const run = asNetworkOp(dir, op, () => new Promise<void>((resolve) => (finish = resolve)));
  return async () => {
    finish();
    await act(async () => void (await run));
  };
}

describe('GitWaiting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    h.desktop = true;
  });
  afterEach(() => vi.useRealTimers());

  it('says it is reading until there are facts, and is silent when idle', () => {
    const { rerender, container } = render(<GitWaiting directoryPath="/shop" reading />);
    expect(screen.getByRole('status')).toHaveTextContent('Reading the repository…');
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<GitWaiting directoryPath={null} reading={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('a dialog opened again during a Sync says so at once, and can cancel it', async () => {
    const finish = start('/shop');
    render(<GitWaiting directoryPath="/shop" reading />);
    expect(screen.getByRole('status')).toHaveTextContent('Sync is still running');
    h.cancel.mockResolvedValueOnce({ ok: true, cancelled: true });
    await act(
      async () => void fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }))
    );
    expect(h.cancel).toHaveBeenCalledWith('/shop');
    expect(h.info).not.toHaveBeenCalled();
    h.cancel.mockResolvedValueOnce({ ok: true, cancelled: false });
    await act(
      async () => void fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }))
    );
    expect(h.info).toHaveBeenCalledOnce();
    await finish();
    expect(screen.getByRole('status')).toHaveTextContent('Reading the repository…');
  });

  it('next to known facts, only a slow remote is worth a line', async () => {
    const { container } = render(<GitWaiting directoryPath="/shop" reading={false} />);
    let finish = () => Promise.resolve();
    act(() => {
      finish = start('/shop', 'Fetch');
    });
    expect(container).toBeEmptyDOMElement();
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.getByRole('status')).toHaveTextContent('Fetch is still running');
    h.desktop = false;
    await act(async () => void fireEvent.click(screen.getByRole('button')));
    expect(h.info).not.toHaveBeenCalled();
    await finish();
    expect(container).toBeEmptyDOMElement();
  });

  it('runs an operation without a folder unmarked', async () => {
    await start(null)();
    render(<GitWaiting directoryPath={null} reading />);
    expect(screen.getByRole('status')).toHaveTextContent('Reading');
  });
});
