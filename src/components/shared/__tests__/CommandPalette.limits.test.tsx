import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'dark', setTheme: vi.fn() }) }));
const openCollectionItem = vi.hoisted(() => vi.fn());
vi.mock('@/features/collections/lib/openCollectionItem', () => ({ openCollectionItem }));

import { useCollectionStore } from '@/store/useCollectionStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import CommandPalette from '../CommandPalette';
import { GROUP_ROW_LIMIT, groupItems, type PaletteItem } from '../CommandPaletteParts';

const request = (i: number) => ({
  id: `r-${i}`,
  name: `Request ${i}`,
  type: 'request',
  request: { id: `r-${i}`, name: `Request ${i}`, type: 'http', method: 'GET', url: '/' },
});

const requestRows = () => document.querySelectorAll('[id^="cmd-option-req-"]');
const input = () => screen.getByRole('combobox');

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  openCollectionItem.mockReset();
  useHistoryStore.setState({ history: [] });
  useCollectionStore.setState({
    collections: [
      {
        id: 'c',
        name: 'Big',
        items: [
          {
            id: 'f',
            name: 'Folder',
            type: 'folder',
            items: Array.from({ length: 700 }, (_, i) => request(i)),
          },
        ],
      },
    ] as never,
  });
});

describe('CommandPalette with a large collection', () => {
  it('draws a limited number of rows per group and says how many it left out', () => {
    render(<CommandPalette open onOpenChange={vi.fn()} />);
    expect(requestRows()).toHaveLength(GROUP_ROW_LIMIT);
    expect(screen.getByText('650 more. Type to find them.')).toBeInTheDocument();
    // The other groups stay within reach, and the footer counts every match.
    expect(screen.getByRole('option', { name: /Toggle sidebar/ })).toBeInTheDocument();
    expect(screen.getByText(/^7\d\d results$/)).toBeInTheDocument();
  });

  it('finds and opens a request that is not among the drawn rows', () => {
    render(<CommandPalette open onOpenChange={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'request 654' } });
    expect(requestRows()[0]).toHaveTextContent('Request 654');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(openCollectionItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'r-654' }));
  });

  it('arrow keys go from the last drawn request to the next group', () => {
    render(<CommandPalette open onOpenChange={vi.fn()} />);
    const field = input();
    for (let i = 0; i < GROUP_ROW_LIMIT; i++) fireEvent.keyDown(field, { key: 'ArrowDown' });
    const selected = document.querySelector('[role="option"][aria-selected="true"]');
    expect(selected?.id).not.toMatch(/^cmd-option-req-/);
    expect(field).toHaveAttribute('aria-activedescendant', selected?.id);
  });
});

describe('groupItems', () => {
  it('orders groups for display and numbers rows across them', () => {
    const item = (group: PaletteItem['group'], id: string): PaletteItem => ({
      id,
      kind: 'action',
      name: id,
      group,
      onSelect: () => {},
    });
    const { groups, shown } = groupItems([
      item('Settings', 's'),
      item('Requests', 'a'),
      item('Requests', 'b'),
    ]);
    expect(groups.map((g) => [g.group, g.start, g.hidden])).toEqual([
      ['Requests', 0, 0],
      ['Settings', 2, 0],
    ]);
    expect(shown.map((i) => i.id)).toEqual(['a', 'b', 's']);
  });
});
