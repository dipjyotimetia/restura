import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  clampSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SidebarResizeHandle,
} from '../SidebarResizeHandle';

function setup(width = 300) {
  const onResize = vi.fn();
  const onCommit = vi.fn();
  render(<SidebarResizeHandle width={width} onResize={onResize} onCommit={onCommit} />);
  return { handle: screen.getByRole('separator', { name: 'Resize sidebar' }), onResize, onCommit };
}

describe('clampSidebarWidth', () => {
  it('defaults missing values and clamps to the limits', () => {
    expect(clampSidebarWidth(undefined)).toBe(SIDEBAR_DEFAULT_WIDTH);
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_DEFAULT_WIDTH);
    expect(clampSidebarWidth(10)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampSidebarWidth(9999)).toBe(SIDEBAR_MAX_WIDTH);
  });
});

describe('SidebarResizeHandle', () => {
  it('steps with arrows (Shift for larger) and jumps with Home/End', () => {
    const { handle, onCommit } = setup(300);
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(handle, { key: 'Home' });
    fireEvent.keyDown(handle, { key: 'End' });
    expect(onCommit.mock.calls.map((c) => c[0])).toEqual([
      316,
      252,
      SIDEBAR_MIN_WIDTH,
      SIDEBAR_MAX_WIDTH,
    ]);
  });

  it('resets on double-click', () => {
    const { handle, onCommit } = setup(400);
    fireEvent.doubleClick(handle);
    expect(onCommit).toHaveBeenCalledWith(SIDEBAR_DEFAULT_WIDTH);
  });

  it('reports live widths while dragging and commits once on release', () => {
    const { handle, onResize, onCommit } = setup(300);
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 150, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 900, pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onResize.mock.calls.map((c) => c[0])).toEqual([350, SIDEBAR_MAX_WIDTH]);
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith(SIDEBAR_MAX_WIDTH);
  });

  it('commits the last width when unmounted mid-drag', () => {
    const onResize = vi.fn();
    const onCommit = vi.fn();
    const { unmount } = render(
      <SidebarResizeHandle width={300} onResize={onResize} onCommit={onCommit} />
    );
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 140, pointerId: 1 });

    unmount();

    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith(340);
  });

  it('commits nothing on unmount when no drag is running', () => {
    const onCommit = vi.fn();
    const { unmount } = render(
      <SidebarResizeHandle width={300} onResize={vi.fn()} onCommit={onCommit} />
    );
    unmount();
    expect(onCommit).not.toHaveBeenCalled();
  });
});
