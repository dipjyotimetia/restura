import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitPendingDrafts } from '@/lib/shared/pendingDrafts';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import type { KeyValue } from '@/types';
import { KeyValueTable } from './KeyValueTable';

let latest: KeyValue[] = [];

function Harness({
  initial,
  resolves,
  headers,
}: {
  initial: KeyValue[];
  resolves?: boolean;
  headers?: boolean;
}) {
  const [items, setItems] = useState(initial);
  latest = items;
  return (
    <KeyValueTable
      items={items}
      onChange={setItems}
      itemLabel="Kafka header"
      addLabel="Add header"
      {...(resolves && { resolvesVariables: 'connection' as const })}
      {...(headers && { httpHeaders: true })}
    />
  );
}

const row = (over: Partial<KeyValue> = {}): KeyValue => ({
  id: 'h1',
  key: 'x-token',
  value: 'abc',
  enabled: true,
  ...over,
});

describe('KeyValueTable', () => {
  beforeEach(() => {
    latest = [];
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
    useGlobalsStore.setState({ vars: {} });
  });

  it('cues the blank row with the given label and adds what is typed there', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.type(screen.getByPlaceholderText('Add header'), 'trace-id{Enter}');
    expect(latest).toHaveLength(1);
    expect(latest[0]).toMatchObject({ key: 'trace-id', value: '', enabled: true });
    expect(screen.getByRole('textbox', { name: 'Kafka header key, row 1' })).toBeInTheDocument();
  });

  it('fills the first known value when a suggested header is picked in the blank row', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} headers />);
    await user.type(screen.getByRole('combobox', { name: 'New entry key' }), 'content-type{Enter}');
    expect(screen.getByRole('combobox', { name: 'New entry value' })).toHaveValue(
      'application/json'
    );
  });

  it('commits the ghost row with its values on Enter', () => {
    render(<Harness initial={[]} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'New entry key' }), {
      target: { value: 'trace-id' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'New entry value' }), {
      target: { value: '42' },
    });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New entry value' }), { key: 'Enter' });
    expect(latest).toEqual([
      expect.objectContaining({ key: 'trace-id', value: '42', enabled: true }),
    ]);
  });

  it('marks rows that are not sent, with the reason, and leaves them out of the count', () => {
    render(
      <KeyValueTable
        items={[row({ id: 'a', key: 'Host' }), row({ id: 'b', key: 'Accept' })]}
        onChange={vi.fn()}
        itemLabel="header"
        addLabel="Add header"
        unsentReasonFor={(key) => (key === 'Host' ? 'It comes from the URL.' : undefined)}
      />
    );
    expect(screen.getAllByRole('note').map((note) => note.getAttribute('aria-label'))).toEqual([
      'Not sent: It comes from the URL.',
    ]);
    expect(screen.getByText('1 of 2 sent')).toBeInTheDocument();
  });

  it('several rows can be typed in a run with Tab and Enter', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} headers />);
    await user.click(screen.getByRole('combobox', { name: 'New entry key' }));
    // `application/json` is also a suggestion: typed in full, Enter adds the row.
    await user.keyboard('X-One{Tab}1{Enter}Accept{Tab}application/json{Enter}X-Two{Tab}2{Enter}');
    expect(latest.map((r) => [r.key, r.value])).toEqual([
      ['X-One', '1'],
      ['Accept', 'application/json'],
      ['X-Two', '2'],
    ]);
    expect(screen.getByRole('combobox', { name: 'New entry key' })).toHaveFocus();
  });

  it('adds the typed row once when a shortcut commits it before focus leaves', () => {
    render(<Harness initial={[]} />);
    const key = screen.getByRole('textbox', { name: 'New entry key' });
    key.focus();
    fireEvent.change(key, { target: { value: 'x-draft' } });
    // Ctrl+S, Ctrl+Tab, a menu item or a quit: nothing blurs the field.
    act(() => {
      commitPendingDrafts();
      commitPendingDrafts();
      key.blur();
    });
    expect(latest.map((r) => r.key)).toEqual(['x-draft']);
    expect(key).toHaveValue('');
    act(() => commitPendingDrafts());
    expect(latest).toHaveLength(1);
  });

  it('edits and removes a row, keeping the others', () => {
    render(<Harness initial={[row(), row({ id: 'h2', key: 'keep' })]} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Kafka header value, row 1' }), {
      target: { value: 'changed' },
    });
    expect(latest[0]).toMatchObject({ id: 'h1', value: 'changed' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Kafka header x-token' }));
    expect(latest.map((r) => r.id)).toEqual(['h2']);
  });

  it('replaces the list from bulk edit', async () => {
    render(<Harness initial={[row()]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Bulk edit' }));
    const text = screen.getByRole('textbox', { name: 'Bulk edit Kafka headers' });
    fireEvent.change(text, { target: { value: 'a: 1\n//b: 2' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(latest.map((r) => [r.key, r.value, r.enabled])).toEqual([
      ['a', '1', true],
      ['b', '2', false],
    ]);
  });

  it('highlights {{vars}} only when the send path resolves them', () => {
    const value = row({ value: '{{token}}' });
    const { container, unmount } = render(<Harness initial={[value]} />);
    expect(container.querySelector('[data-var]')).toBeNull();
    unmount();
    const resolved = render(<Harness initial={[value]} resolves />);
    expect(resolved.container.querySelector('[data-var]')).not.toBeNull();
  });
});

describe('KeyValueTable add-row line and the send shortcut', () => {
  let sends: KeyValue[][] = [];
  const onKeyDown = (e: KeyboardEvent) => {
    // Mirrors the protocol send listeners: skip what another handler consumed.
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.defaultPrevented) sends.push(latest);
  };
  beforeEach(() => {
    sends = [];
    latest = [];
    window.addEventListener('keydown', onKeyDown);
  });
  afterEach(() => window.removeEventListener('keydown', onKeyDown));

  it('Ctrl+Enter commits the typed row, then sends with it', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.type(screen.getByLabelText('New entry key'), 'a');
    await user.type(screen.getByLabelText('New entry value'), '1');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await vi.waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]?.map((r) => [r.key, r.value])).toEqual([['a', '1']]);
  });

  it('Ctrl+Enter in a header-name field with suggestions sends, not picks a suggestion', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} headers />);
    const key = screen.getByLabelText('New entry key');
    // "Acc" matches Accept and friends, so the suggestion list is open.
    await user.type(key, 'Acc');
    expect(await screen.findByRole('listbox')).toBeInTheDocument();
    await user.keyboard('{Control>}{Enter}{/Control}');
    await vi.waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]?.map((r) => r.key)).toEqual(['Acc']);
    expect(key).toHaveValue('');
  });

  it('Ctrl+Enter with nothing typed passes straight through to send', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[row()]} />);
    await user.click(screen.getByLabelText('New entry key'));
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(sends).toHaveLength(1);
    expect(latest).toHaveLength(1);
  });
});
