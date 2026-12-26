import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NoOpenTabs } from '../NoOpenTabs';

describe('NoOpenTabs', () => {
  it('offers a new request, and leaves the sample collection to the sidebar', () => {
    const onNewRequest = vi.fn();
    render(<NoOpenTabs onNewRequest={onNewRequest} />);
    fireEvent.click(screen.getByRole('button', { name: 'New HTTP request' }));
    expect(onNewRequest).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /sample/i })).toBeNull();
  });
});
