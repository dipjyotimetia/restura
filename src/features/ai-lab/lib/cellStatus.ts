export type PlaygroundCellStatus = 'waiting' | 'streaming' | 'done' | 'error';

/**
 * Final status of a Playground cell when its stream ends. A cell that already
 * errored stays errored (an `error` event is followed by `onEnd`), and a
 * cancelled stream is partial output, so neither may read as a finished
 * ("done") result that can be saved as a dataset reference.
 */
export function finalCellStatus(
  current: PlaygroundCellStatus,
  reason: 'done' | 'cancelled' | 'error'
): PlaygroundCellStatus {
  if (current === 'error' || reason === 'error' || reason === 'cancelled') return 'error';
  return 'done';
}
