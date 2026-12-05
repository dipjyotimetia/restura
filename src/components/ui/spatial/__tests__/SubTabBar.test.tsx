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
});
