import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextMenuItem } from '@/components/ui/context-menu';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { LazyDropdownButton, useLazyContextMenu } from '../lazyRowMenus';

function Row({ name = 'Row' }: { name?: string }) {
  const { rowProps, rowStyle, menu } = useLazyContextMenu(() => (
    <ContextMenuItem>Rename</ContextMenuItem>
  ));
  return (
    <div>
      <button type="button" {...rowProps} style={rowStyle}>
        {name}
      </button>
      {menu}
      <LazyDropdownButton
        aria-label={`${name} options`}
        renderItems={() => <DropdownMenuItem>Duplicate</DropdownMenuItem>}
      />
    </div>
  );
}

const row = () => screen.getByRole('button', { name: 'Row' });
const options = () => screen.getByRole('button', { name: 'Row options' });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('lazy row menus', () => {
  it('adds no document key listeners until a menu is opened', () => {
    const add = vi.spyOn(document, 'addEventListener');
    render(
      Array.from({ length: 20 }, (_, i) => `r${i}`).map((name) => <Row key={name} name={name} />)
    );
    expect(add.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(0);
  });

  it('keeps the row mounted when its context menu first opens, and reopens it', () => {
    render(<Row />);
    const before = row();
    fireEvent.contextMenu(before, { button: 2 });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(row()).toBe(before);
    fireEvent.contextMenu(before, { button: 2 });
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('opens after a touch long-press, but not when the finger moves or lifts', () => {
    vi.useFakeTimers();
    render(<Row />);
    const touch = { pointerType: 'touch', clientX: 5, clientY: 6 };
    for (const cancel of [fireEvent.pointerMove, fireEvent.pointerUp, fireEvent.pointerCancel]) {
      fireEvent.pointerDown(row(), touch);
      cancel(row(), touch);
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.queryByRole('menu')).toBeNull();
    }
    fireEvent.pointerDown(row(), { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.pointerDown(row(), touch);
    act(() => vi.advanceTimersByTime(700));
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('highlights the first item when opened from the keyboard, not the mouse', async () => {
    render(<Row />);
    row().focus();
    fireEvent.contextMenu(row(), { button: 0 });
    await vi.waitFor(() => expect(screen.getByRole('menuitem')).toHaveFocus());
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await vi.waitFor(() => expect(row()).toHaveFocus());
  });

  it.each(['Enter', ' ', 'ArrowDown'])('opens the options button with key %j', async (key) => {
    render(<Row />);
    expect(options()).toHaveAttribute('aria-haspopup', 'menu');
    options().focus();
    fireEvent.keyDown(options(), { key });
    await vi.waitFor(() => expect(screen.getByRole('menuitem')).toHaveFocus());
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await vi.waitFor(() => expect(options()).toHaveFocus());
  });

  it('opens the options button on a left press only', () => {
    render(<Row />);
    fireEvent.keyDown(options(), { key: 'a' });
    fireEvent.pointerDown(options(), { button: 2 });
    fireEvent.pointerDown(options(), { button: 0, ctrlKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerDown(options(), { button: 0 });
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});
