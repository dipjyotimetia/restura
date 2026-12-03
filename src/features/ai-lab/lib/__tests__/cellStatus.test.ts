import { describe, expect, it } from 'vitest';
import { finalCellStatus } from '../cellStatus';

describe('finalCellStatus', () => {
  it('keeps error when the cell already errored and the stream ends "done"', () => {
    expect(finalCellStatus('error', 'done')).toBe('error');
  });
  it('treats cancelled (partial) output as not done', () => {
    expect(finalCellStatus('streaming', 'cancelled')).toBe('error');
  });
  it('finishes a healthy stream as done', () => {
    expect(finalCellStatus('streaming', 'done')).toBe('done');
  });
});
