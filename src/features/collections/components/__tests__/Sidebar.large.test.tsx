import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSidebarTreeStore } from '@/store/useSidebarTreeStore';
import { SEARCH_ROW_LIMIT } from '../../lib/treeCollapse';
import Sidebar from '../Sidebar';

// By label and text: role queries over hundreds of rows are slow in jsdom.
const searchBox = () => screen.getByLabelText('Search collections');
const more = () => screen.queryByText(/Type more to narrow the search/);
const rows = () => document.querySelectorAll('[data-tree-row]').length;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  useSidebarTreeStore.setState({ open: {} });
  useCollectionStore.setState({
    activeCollectionId: null,
    collections: [
      {
        id: 'big',
        name: 'Big',
        items: Array.from({ length: 10 }, (_, f) => ({
          id: `f${f}`,
          name: `Folder ${f}`,
          type: 'folder',
          items: Array.from({ length: 60 }, (_, i) => ({
            id: `f${f}-r${i}`,
            name: `Call ${f}.${i}`,
            type: 'request',
            request: { id: `f${f}-r${i}`, name: 'x', type: 'http', method: 'GET', url: '/' },
          })),
        })),
      },
    ] as never,
  });
});

describe('Sidebar with a large collection', () => {
  it('draws the folders closed at first and opens the one clicked', () => {
    render(<Sidebar />);
    expect(rows()).toBe(11);
    fireEvent.click(screen.getByText('Folder 3'));
    expect(rows()).toBe(71);
    expect(useSidebarTreeStore.getState().open).toEqual({ f3: true });
  });

  it('a search draws a limited number of matches and says how many it left out', () => {
    render(<Sidebar />);
    fireEvent.change(searchBox(), { target: { value: 'call' } });
    // The limit, and the collection's own row.
    expect(rows()).toBe(SEARCH_ROW_LIMIT + 1);
    expect(more()).toHaveTextContent(`${610 - SEARCH_ROW_LIMIT} more.`);
    fireEvent.change(searchBox(), { target: { value: 'call 9.59' } });
    expect(rows()).toBe(3);
    expect(more()).toBeNull();
  });
});
