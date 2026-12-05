import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import JsonTree from '../JsonTree';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const value = { a: 1, b: { c: 2 }, d: [true] };

const label = (el: Element | null) => el?.querySelector('[data-row]')?.textContent ?? '';

describe('JsonTree keyboard support', () => {
  it('has a single Tab stop, with copy actions out of the Tab order', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">before</button>
        <JsonTree value={value} />
        <button type="button">after</button>
      </>
    );
    await user.click(screen.getByRole('button', { name: 'before' }));
    await user.tab();
    expect(document.activeElement).toHaveAttribute('role', 'treeitem');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'after' }));
    for (const btn of screen.getAllByRole('button', { name: /Copy (path|value)/ })) {
      expect(btn).toHaveAttribute('tabindex', '-1');
    }
  });

  it('moves with arrows, Home and End, and expands / collapses with arrows and Enter', async () => {
    const user = userEvent.setup();
    render(<JsonTree value={value} />);
    const items = () => screen.getAllByRole('treeitem');
    items()[0]?.focus();

    await user.keyboard('{ArrowDown}');
    expect(label(document.activeElement)).toContain('"a":');
    await user.keyboard('{ArrowDown}');
    const b = document.activeElement;
    expect(label(b)).toContain('"b":');
    expect(b).toHaveAttribute('aria-expanded', 'true');

    // Left collapses an open node; Right re-expands it; Right again enters the first child.
    await user.keyboard('{ArrowLeft}');
    expect(b).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{ArrowRight}');
    expect(b).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{ArrowRight}');
    expect(label(document.activeElement)).toContain('"c":');
    // Left on a leaf goes to its parent.
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(b);

    await user.keyboard('{Enter}');
    expect(b).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard(' ');
    expect(b).toHaveAttribute('aria-expanded', 'true');

    await user.keyboard('{End}');
    expect(label(document.activeElement)).toContain('0:');
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(items()[0]);
    // The focused item is the one Tab stop.
    expect(items().filter((el) => el.tabIndex === 0)).toEqual([items()[0]]);
  });

  it('copies the focused node path with c and its value with Shift+C', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<JsonTree value={value} />);
    screen.getAllByRole('treeitem')[0]?.focus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    await user.keyboard('c');
    expect(writeText).toHaveBeenLastCalledWith('$.b');
    await user.keyboard('{Shift>}C{/Shift}');
    expect(writeText).toHaveBeenLastCalledWith('{\n  "c": 2\n}');
  });
});
