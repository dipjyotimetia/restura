import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SubTabBar } from '../SubTabBar';

describe('SubTabBar', () => {
  it('shows counts only when greater than 0 and scrolls instead of clipping', () => {
    const onChange = vi.fn();
    render(
      <SubTabBar
        tabs={[
          { value: 'body', label: 'Body' },
          { value: 'headers', label: 'Headers', count: 0 },
          { value: 'params', label: 'Params', count: 3 },
        ]}
        value="body"
        onChange={onChange}
      />
    );
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toMatchInlineSnapshot(`
      [
        "Body",
        "Headers",
        "Params3",
      ]
    `);
    expect(screen.getByRole('tablist').className).toContain('overflow-x-auto');
    fireEvent.click(screen.getByRole('tab', { name: /Params/ }));
    expect(onChange).toHaveBeenCalledWith('params');
  });

  it('draws a failure badge red, selected or not', () => {
    const tabs = [
      { value: 'body', label: 'Body', badge: 'JSON' },
      { value: 'tests', label: 'Tests', badge: '0/1', badgeFailed: true },
    ];
    const { rerender } = render(<SubTabBar tabs={tabs} value="body" onChange={vi.fn()} />);
    expect(screen.getByText('0/1').className).toContain('text-danger');
    expect(screen.getByText('JSON').className).not.toContain('text-danger');
    rerender(<SubTabBar tabs={tabs} value="tests" onChange={vi.fn()} />);
    expect(screen.getByText('0/1').className).toContain('text-danger');
    expect(screen.getByText('0/1').style.color).toBe('');
  });

  it('gives late right-hand controls their own row when both do not fit', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
    const tab = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(80);
    const controls = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(100);
    const tabs = [
      { value: 'body', label: 'Body' },
      { value: 'headers', label: 'Headers' },
    ];
    const bar = (right?: React.ReactNode) => (
      <SubTabBar tabs={tabs} value="body" onChange={vi.fn()} right={right} />
    );
    const { container, rerender } = render(bar());
    expect(container.firstChild).not.toHaveClass('flex-wrap');
    rerender(bar(<button type="button">Raw</button>));
    expect(container.firstChild).toHaveClass('flex-wrap');
    rerender(bar());
    expect(container.firstChild).not.toHaveClass('flex-wrap');
    for (const spy of [width, tab, controls]) spy.mockRestore();
  });
});
