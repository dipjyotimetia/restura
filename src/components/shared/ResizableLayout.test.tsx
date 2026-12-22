import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ResizableLayout from './ResizableLayout';

const renderLayout = (props: Partial<React.ComponentProps<typeof ResizableLayout>> = {}) =>
  render(
    <ResizableLayout {...props}>
      <div>left</div>
      <div>right</div>
    </ResizableLayout>
  );

describe('ResizableLayout', () => {
  it('renders both children', () => {
    renderLayout();
    expect(screen.getByText('left')).toBeInTheDocument();
    expect(screen.getByText('right')).toBeInTheDocument();
  });

  it('defaults the separator to the 50% midpoint', () => {
    renderLayout();
    expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '50');
  });

  it.each(['horizontal', 'vertical'] as const)(
    'shows a grip instead of a full line between %s cards',
    (orientation) => {
      renderLayout({ gutter: true, orientation });
      const handle = screen.getByRole('separator');
      expect(handle).not.toHaveClass('bg-sp-line');
      expect(handle).toHaveClass(orientation === 'horizontal' ? 'after:h-8' : 'after:w-8');
    }
  );

  describe('uncontrolled keyboard resize', () => {
    it('steps the split by 5% on arrow keys', () => {
      renderLayout();
      const handle = screen.getByRole('separator');
      fireEvent.keyDown(handle, { key: 'ArrowRight' });
      expect(handle).toHaveAttribute('aria-valuenow', '55');
      fireEvent.keyDown(handle, { key: 'ArrowLeft' });
      expect(handle).toHaveAttribute('aria-valuenow', '50');
    });

    it('clamps at the minimum (30%) when stepping down past it', () => {
      renderLayout();
      const handle = screen.getByRole('separator');
      for (let i = 0; i < 10; i++) fireEvent.keyDown(handle, { key: 'ArrowLeft' });
      expect(handle).toHaveAttribute('aria-valuenow', '30');
    });

    it('clamps at the maximum (70%) when stepping up past it', () => {
      renderLayout();
      const handle = screen.getByRole('separator');
      for (let i = 0; i < 10; i++) fireEvent.keyDown(handle, { key: 'ArrowRight' });
      expect(handle).toHaveAttribute('aria-valuenow', '70');
    });

    it('takes a coarse step with Shift and jumps to the limits with Home/End', () => {
      renderLayout();
      const handle = screen.getByRole('separator');
      fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
      expect(handle).toHaveAttribute('aria-valuenow', '65');
      expect(handle).toHaveAttribute('aria-valuetext', '65% / 35%');
      fireEvent.keyDown(handle, { key: 'Home' });
      expect(handle).toHaveAttribute('aria-valuenow', '30');
      fireEvent.keyDown(handle, { key: 'End' });
      expect(handle).toHaveAttribute('aria-valuenow', '70');
    });

    it('honours custom min/max bounds', () => {
      renderLayout({ minSplit: 20, maxSplit: 80, defaultSplit: 50 });
      const handle = screen.getByRole('separator');
      for (let i = 0; i < 20; i++) fireEvent.keyDown(handle, { key: 'ArrowRight' });
      expect(handle).toHaveAttribute('aria-valuenow', '80');
    });
  });

  describe('controlled mode', () => {
    it('renders the controlled split value', () => {
      renderLayout({ split: 40 });
      expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '40');
    });

    it('re-clamps an out-of-range controlled value on read', () => {
      const { rerender } = renderLayout({ split: 95 });
      expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '70');
      rerender(
        <ResizableLayout split={5}>
          <div>left</div>
          <div>right</div>
        </ResizableLayout>
      );
      expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '30');
    });

    it('emits clamped changes via onSplitChange and does not self-mutate', () => {
      const onSplitChange = vi.fn();
      renderLayout({ split: 50, onSplitChange });
      const handle = screen.getByRole('separator');
      fireEvent.keyDown(handle, { key: 'ArrowRight' });
      expect(onSplitChange).toHaveBeenCalledWith(55);
      // Controlled: the parent owns the value, so the DOM stays put until the
      // prop changes.
      expect(handle).toHaveAttribute('aria-valuenow', '50');
    });

    it('clamps the emitted value at the max bound', () => {
      const onSplitChange = vi.fn();
      renderLayout({ split: 69, onSplitChange });
      fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowRight' });
      // 69 + 5 = 74 → clamped to 70
      expect(onSplitChange).toHaveBeenCalledWith(70);
    });

    // jsdom has no PointerEvent: a MouseEvent carrying pointerId stands in.
    const pointer = (type: string, init: MouseEventInit & { pointerId?: number }) => {
      const ev = new MouseEvent(type, { bubbles: true, ...init });
      Object.defineProperty(ev, 'pointerId', { value: init.pointerId ?? 1 });
      return ev;
    };

    it('persists a drag once on release, not on every move', () => {
      // Regression: routing each move to the persisted store wrote to
      // IndexedDB 60–120× per drag. The gesture must commit a single time.
      const onSplitChange = vi.fn();
      renderLayout({ split: 50, onSplitChange });
      const handle = screen.getByRole('separator');
      fireEvent(handle, pointer('pointerdown', { button: 0 }));
      fireEvent(handle, pointer('pointermove', { clientX: 100, clientY: 100 }));
      fireEvent(handle, pointer('pointermove', { clientX: 120, clientY: 120 }));
      // A different pointer (second finger) is ignored.
      fireEvent(handle, pointer('pointerup', { pointerId: 2 }));
      fireEvent(handle, pointer('pointermove', { clientX: 140, clientY: 140 }));
      // Nothing persisted while dragging — the live preview stays local.
      expect(onSplitChange).not.toHaveBeenCalled();
      fireEvent(handle, pointer('pointerup', {}));
      // Exactly one commit, on release.
      expect(onSplitChange).toHaveBeenCalledTimes(1);
    });

    it('ignores non-primary buttons and ends cleanly on pointercancel', () => {
      const onSplitChange = vi.fn();
      renderLayout({ split: 50, onSplitChange });
      const handle = screen.getByRole('separator');
      fireEvent(handle, pointer('pointerdown', { button: 2 }));
      fireEvent(handle, pointer('pointermove', { clientX: 100, clientY: 100 }));
      fireEvent(handle, pointer('pointerup', {}));
      expect(onSplitChange).not.toHaveBeenCalled();

      fireEvent(handle, pointer('pointerdown', { button: 0 }));
      fireEvent(handle, pointer('pointercancel', {}));
      expect(onSplitChange).not.toHaveBeenCalled();
      expect(document.body.style.cursor).toBe('');
    });
  });
});
