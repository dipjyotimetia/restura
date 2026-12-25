import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionRequestResult } from '../../lib/collectionRunner';
import { RunResultList } from '../RunResultList';

const drawn = vi.hoisted(() => vi.fn());
vi.mock('../RunResultRow', () => ({
  RunResultRow: ({ result }: { result: { itemName: string } }) => {
    drawn();
    return <p>{result.itemName}</p>;
  },
}));

const results = (count: number, run = 'a'): CollectionRequestResult[] =>
  Array.from({ length: count }, (_, index) => ({
    itemId: 'r',
    itemName: `${run}${index}`,
    protocol: 'http',
    iteration: index,
    status: 'success',
    assertions: [],
  }));

describe('RunResultList', () => {
  beforeEach(() => drawn.mockClear());

  it('draws only the last chunk again when results are added', () => {
    const all = results(1010);
    const view = render(<RunResultList results={all.slice(0, 1005)} showIteration />);
    expect(drawn).toHaveBeenCalledTimes(1005);
    drawn.mockClear();
    view.rerender(<RunResultList results={all} showIteration />);
    expect(drawn).toHaveBeenCalledTimes(10);
    expect(screen.getAllByRole('paragraph')).toHaveLength(1010);
    drawn.mockClear();
    view.rerender(<RunResultList results={[...all]} showIteration />);
    expect(drawn).not.toHaveBeenCalled();
  });

  it('shows a new run of the same length, and nothing for an empty one', () => {
    const view = render(<RunResultList results={results(3)} showIteration={false} />);
    view.rerender(<RunResultList results={results(3, 'b')} showIteration={false} />);
    expect(screen.queryByText('a1')).toBeNull();
    expect(screen.getByText('b1')).toBeInTheDocument();
    view.rerender(<RunResultList results={[]} showIteration={false} />);
    expect(screen.queryByRole('paragraph')).toBeNull();
  });
});
