import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leaveSendShortcut } from '../leaveSendShortcut';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../select';

const send = vi.fn();
/** Like the send shortcut: skips a key press that something else has used. */
const onKeyDown = (e: KeyboardEvent) => {
  if (e.ctrlKey && e.key === 'Enter' && !e.defaultPrevented) {
    e.preventDefault();
    send();
  }
};

describe('Ctrl+Enter on a focused trigger', () => {
  beforeEach(() => {
    send.mockClear();
    window.addEventListener('keydown', onKeyDown);
    // Radix scrolls the selected item into view on open; jsdom has no layout.
    Element.prototype.scrollIntoView ??= () => {};
  });
  afterEach(() => window.removeEventListener('keydown', onKeyDown));

  it('sends instead of opening a select; plain Enter still opens it', async () => {
    const user = userEvent.setup();
    render(
      <Select value="a">
        <SelectTrigger aria-label="Kind">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">A</SelectItem>
        </SelectContent>
      </Select>
    );
    screen.getByRole('combobox', { name: 'Kind' }).focus();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    await user.keyboard('{Enter}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('sends instead of opening a menu', async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" onKeyDown={leaveSendShortcut}>
            GET
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content>
          <DropdownMenu.Item>POST</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    );
    screen.getByRole('button', { name: 'GET' }).focus();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
