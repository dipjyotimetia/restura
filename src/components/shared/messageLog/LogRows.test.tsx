import { fireEvent, render, screen } from '@testing-library/react';
import { memo } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LOG_CHUNK_SIZE, type LogRowProps, LogRows } from './LogRows';

interface Item {
  id: string;
  text: string;
}

const rendered = vi.fn();
// Not memoised: every render of its chunk renders the row, so the count shows
// which chunks React touched.
const Row = ({ item, selected, onSelect }: LogRowProps<Item>) => {
  rendered(item.id);
  return (
    <button type="button" aria-pressed={selected} onClick={() => onSelect(item.id)}>
      {item.text}
    </button>
  );
};
const ListRow = memo(({ item }: LogRowProps<Item>) => <li>{item.text}</li>);

const make = (from: number, to: number): Item[] =>
  Array.from({ length: to - from }, (_, i) => ({ id: `m${from + i}`, text: `msg ${from + i}` }));

const texts = () => screen.getAllByRole('button').map((b) => b.textContent);

describe('LogRows', () => {
  it('renders every row, in order, in chunks', () => {
    const { container } = render(<LogRows items={make(0, 120)} Row={Row} rowHeight={20} />);
    expect(texts()).toEqual(make(0, 120).map((m) => m.text));
    expect(container.querySelectorAll('[data-log-chunk]')).toHaveLength(3);
  });

  it('re-renders only the first and last chunks as a capped log rolls', () => {
    const all = make(0, 1020);
    const view = render(<LogRows items={all.slice(0, 1000)} Row={Row} rowHeight={20} />);
    const middle = screen.getByText('msg 500');
    rendered.mockClear();
    view.rerender(<LogRows items={all.slice(20)} Row={Row} rowHeight={20} />);
    expect(rendered.mock.calls.length).toBeLessThanOrEqual(LOG_CHUNK_SIZE * 2);
    expect(texts()).toEqual(all.slice(20).map((m) => m.text));
    expect(screen.getByText('msg 500')).toBe(middle);
  });

  it('shows the right rows after filtering, clearing and a full replacement', () => {
    const all = make(0, 200);
    const view = render(<LogRows items={all} Row={Row} rowHeight={20} />);
    for (const next of [
      all.filter((_, i) => i % 3 === 1),
      all,
      make(900, 1030),
      all.slice(70, 75),
    ]) {
      view.rerender(<LogRows items={next} Row={Row} rowHeight={20} />);
      expect(texts()).toEqual(next.map((m) => m.text));
    }
    view.rerender(<LogRows items={[]} Row={Row} rowHeight={20} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('updates a row replaced in place, and only its chunk', () => {
    const all = make(0, 200);
    const view = render(<LogRows items={all} Row={Row} rowHeight={20} />);
    rendered.mockClear();
    const next = all.map((m) => (m.id === 'm120' ? { ...m, text: 'acked' } : m));
    view.rerender(<LogRows items={next} Row={Row} rowHeight={20} />);
    expect(screen.getByText('acked')).toBeInTheDocument();
    expect(rendered).toHaveBeenCalledTimes(LOG_CHUNK_SIZE);
  });

  it('marks the selected row and reports clicks', () => {
    const onSelect = vi.fn();
    const items = make(0, 120);
    const view = render(<LogRows items={items} Row={Row} rowHeight={20} onSelect={onSelect} />);
    fireEvent.click(screen.getByText('msg 60'));
    expect(onSelect).toHaveBeenCalledWith('m60');
    view.rerender(
      <LogRows items={items} Row={Row} rowHeight={20} onSelect={onSelect} selectedId="m60" />
    );
    expect(screen.getAllByRole('button', { pressed: true })).toEqual([screen.getByText('msg 60')]);
  });

  it('can render list chunks', () => {
    render(<LogRows items={make(0, 60)} Row={ListRow} rowHeight={20} as="ul" />);
    expect(screen.getAllByRole('list')).toHaveLength(2);
  });
});
