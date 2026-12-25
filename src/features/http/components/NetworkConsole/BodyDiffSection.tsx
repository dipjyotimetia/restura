import { useMemo } from 'react';
import type { diffBodies } from '@/lib/shared/bodyDiff';
import type { LineDiffEntry } from '@/lib/shared/line-diff';
import { cn } from '@/lib/shared/utils';

/** Unchanged lines kept around each change. */
const CONTEXT = 3;
const MAX_ROWS = 2000;

type Row = LineDiffEntry | { op: 'skipped'; text: string };

/** The diff with long unchanged runs folded into one row. */
function foldUnchanged(entries: readonly LineDiffEntry[]): Row[] {
  const rows: Row[] = [];
  let i = 0;
  while (i < entries.length) {
    let end = i;
    while (entries[end]?.op === 'equal') end++;
    if (end === i) {
      rows.push(entries[i++] as LineDiffEntry);
      continue;
    }
    const before = i === 0 ? 0 : CONTEXT;
    const after = end === entries.length ? 0 : CONTEXT;
    const hidden = end - i - before - after;
    if (hidden > 1) {
      rows.push(...entries.slice(i, i + before));
      rows.push({ op: 'skipped', text: `${hidden.toLocaleString('en-US')} unchanged lines` });
      rows.push(...entries.slice(end - after, end));
    } else rows.push(...entries.slice(i, end));
    i = end;
  }
  return rows;
}

const MARK = { added: '+', removed: '−', equal: ' ', skipped: '⋯' } as const;

export function BodyDiffSection({
  title,
  diff,
}: {
  title: string;
  diff: ReturnType<typeof diffBodies>;
}) {
  const { entries, gaveUp, comparedChars } = diff;
  const rows = useMemo(() => foldUnchanged(entries), [entries]);
  const allEqual = entries.every((e) => e.op === 'equal');
  return (
    <div className="px-4 py-3 border-b border-border/60 last:border-b-0 space-y-1.5">
      <h4 className="text-sp-11 font-semibold text-muted-foreground">{title}</h4>
      {comparedChars !== undefined && (
        <p className="text-sp-11 text-warning">
          Only the first {Math.round(comparedChars / 1024)} KB are compared: no more of the earlier
          body was kept.
        </p>
      )}
      {gaveUp && (
        <p className="text-sp-11 text-warning">
          Too much changed to line the two up. The earlier body comes first, then the later one.
        </p>
      )}
      {allEqual ? (
        <p className="text-sp-11 text-muted-foreground italic">No differences.</p>
      ) : (
        <div className="font-mono text-sp-11 leading-relaxed rounded-sp-btn border border-sp-line bg-sp-surface-lo overflow-hidden">
          {rows.slice(0, MAX_ROWS).map((row, i) => (
            <div
              key={i}
              className={cn(
                'px-3 py-px whitespace-pre-wrap break-words',
                row.op === 'added' && 'bg-success/10 text-success',
                row.op === 'removed' && 'bg-danger/10 text-danger',
                row.op === 'equal' && 'text-sp-muted',
                row.op === 'skipped' && 'text-sp-dim italic'
              )}
            >
              <span className="select-none inline-block w-3 mr-2 text-sp-muted">
                {MARK[row.op]}
              </span>
              {row.text || ' '}
            </div>
          ))}
        </div>
      )}
      {rows.length > MAX_ROWS && (
        <p className="text-sp-11 text-muted-foreground">
          {(rows.length - MAX_ROWS).toLocaleString('en-US')} more lines are not shown.
        </p>
      )}
    </div>
  );
}
