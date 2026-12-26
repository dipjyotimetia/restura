import { memo } from 'react';
import { RunResultRow, type RunRow } from './RunResultRow';

const CHUNK_SIZE = 50;
const ROW_HEIGHT = 33;

interface ChunkProps {
  results: readonly RunRow[];
  showIteration: boolean;
}

/** Drawn again only when one of its rows changed. */
const RunResultChunk = memo(
  function RunResultChunk({ results, showIteration }: ChunkProps) {
    return (
      <div
        className="divide-y divide-border/40"
        style={{
          contentVisibility: 'auto',
          containIntrinsicHeight: `auto ${results.length * ROW_HEIGHT}px`,
        }}
      >
        {results.map((result, index) => (
          <RunResultRow
            key={`${result.itemId}-${result.iteration}-${index}`}
            result={result}
            showIteration={showIteration}
          />
        ))}
      </div>
    );
  },
  (a, b) =>
    a.showIteration === b.showIteration &&
    a.results.length === b.results.length &&
    a.results.every((row, index) => row === b.results[index])
);

/**
 * The requests of a run, drawn in chunks: a new result renders its own chunk only,
 * and the browser skips the ones out of view. A run can have thousands of rows.
 */
export function RunResultList({ results, showIteration }: ChunkProps) {
  const starts = Array.from(
    { length: Math.ceil(results.length / CHUNK_SIZE) },
    (_, index) => index * CHUNK_SIZE
  );
  return (
    <div className="divide-y divide-border/40">
      {starts.map((start) => (
        <RunResultChunk
          key={start}
          results={results.slice(start, start + CHUNK_SIZE)}
          showIteration={showIteration}
        />
      ))}
    </div>
  );
}
