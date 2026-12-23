import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { handleTreeKeyDown } from '../CollectionTree';

function Tree() {
  const actions = { toggleCollapse: vi.fn(), startRename: vi.fn(), deleteItem: vi.fn() };
  return (
    <div role="tree" onKeyDown={(e) => handleTreeKeyDown(e, actions, new Set())}>
      <div role="treeitem" data-tree-row data-item-id="a" data-item-type="collection" tabIndex={-1}>
        A
      </div>
      <div role="treeitem" data-tree-row data-item-id="b" data-item-type="collection" tabIndex={0}>
        B
      </div>
      {/* stands in for a dropdown menu item rendered inside the tree */}
      <button type="button">Menu item</button>
    </div>
  );
}

describe('handleTreeKeyDown', () => {
  it('ignores arrow keys from a menu inside the tree (keeps the roving tab stop)', () => {
    render(<Tree />);
    const menuItem = screen.getByRole('button', { name: 'Menu item' });
    menuItem.focus();
    fireEvent.keyDown(menuItem, { key: 'Home' });
    expect(screen.getByText('B')).toHaveAttribute('tabindex', '0');
    expect(screen.getByText('A')).toHaveAttribute('tabindex', '-1');
    expect(document.activeElement).toBe(menuItem);
  });

  it('still navigates when a row has focus', () => {
    render(<Tree />);
    const b = screen.getByText('B');
    b.focus();
    fireEvent.keyDown(b, { key: 'Home' });
    expect(document.activeElement).toBe(screen.getByText('A'));
  });
});

describe('handleTreeKeyDown: left and right arrows', () => {
  it('step into an open folder and back up to the parent', () => {
    const actions = { toggleCollapse: vi.fn(), startRename: vi.fn(), deleteItem: vi.fn() };
    const row = (name: string, level: number, type: string) => (
      <div
        role="treeitem"
        aria-level={level}
        data-tree-row
        data-item-id={name}
        data-item-type={type}
        tabIndex={-1}
      >
        {name}
      </div>
    );
    render(
      <div role="tree" onKeyDown={(e) => handleTreeKeyDown(e, actions, new Set(['closed']))}>
        {row('col', 1, 'collection')}
        {row('open', 2, 'folder')}
        {row('leaf', 3, 'request')}
        {row('closed', 2, 'folder')}
      </div>
    );
    const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
    screen.getByText('open').focus();
    press('ArrowRight');
    expect(screen.getByText('leaf')).toHaveFocus();
    press('ArrowRight');
    expect(screen.getByText('leaf')).toHaveFocus();
    press('ArrowLeft');
    expect(screen.getByText('open')).toHaveFocus();
    screen.getByText('closed').focus();
    press('ArrowLeft');
    expect(screen.getByText('col')).toHaveFocus();
    expect(actions.toggleCollapse).not.toHaveBeenCalled();
  });
});
