import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useSidebarTreeStore } from '@/store/useSidebarTreeStore';
import type { HistoryItem } from '@/types';
import Sidebar from '../Sidebar';

const entry = (id: string, method: 'GET' | 'POST'): HistoryItem => ({
  id,
  timestamp: Date.now(),
  request: {
    id,
    name: id,
    type: 'http',
    method,
    url: `https://api.test/${id}`,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  },
});

const open = (hash: string) => {
  window.location.hash = hash;
  return render(<Sidebar />);
};

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  window.location.hash = '#/';
  useSidebarTreeStore.setState({ open: {} });
  useCollectionStore.setState({ activeCollectionId: null, collections: [] });
  useHistoryStore.setState({ history: [entry('listed', 'GET'), entry('created', 'POST')] });
});

describe('Sidebar URL state', () => {
  it('opens the panel and the history filter that the address names', () => {
    open('#/?panel=history&method=POST');
    expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: 'POST' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /api\.test\/created$/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /api\.test\/listed$/ })).toBeNull();
  });

  it('writes both choices to the address, and leaves the defaults out', async () => {
    const user = userEvent.setup();
    open('#/');
    await user.click(screen.getByRole('tab', { name: 'History' }));
    await user.click(screen.getByRole('button', { name: 'GET' }));
    expect(window.location.hash).toBe('#/?panel=history&method=GET');
    await user.click(screen.getByRole('button', { name: 'All' }));
    await user.click(screen.getByRole('tab', { name: 'Collections' }));
    expect(window.location.hash).toBe('#/');
  });

  it('falls back to collections and every request for values it does not know', () => {
    open('#/?panel=nope');
    expect(screen.getByRole('tab', { name: 'Collections' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    open('#/?panel=history&method=nope');
    expect(screen.getByRole('button', { name: /api\.test\/listed$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /api\.test\/created$/ })).toBeInTheDocument();
  });
});

describe('Expand all and Collapse all', () => {
  it('is one button that does the other thing once pressed', () => {
    useCollectionStore.setState({
      collections: [
        {
          id: 'c',
          name: 'API',
          items: [{ id: 'f', name: 'Users', type: 'folder', items: [] }],
        },
      ],
    });
    open('#/');
    const expand = screen.queryByRole('button', { name: 'Expand all' });
    if (expand) fireEvent.click(expand);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryByText('Users')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('Users')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Expand all' })).toBeNull();
  });
});
