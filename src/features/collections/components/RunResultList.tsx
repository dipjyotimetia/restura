import { memo } from 'react';
import type { CollectionRequestResult } from '../lib/collectionRunner';
import { RunResultRow } from './RunResultRow';

const CHUNK_SIZE = 50;
const ROW_HEIGHT = 33;

interface ChunkProps {
  results: readonly CollectionRequestResult[];
  showIteration: boolean;
}

/** A run only appends, so a chunk with the same first and last result is unchanged. */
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
    a.results[0] === b.results[0] &&
    a.results.at(-1) === b.results.at(-1)
);

/**
 * The results of a run, drawn in chunks: a new result renders the last chunk only,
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
