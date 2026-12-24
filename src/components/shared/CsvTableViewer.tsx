import { useMemo } from 'react';
import { parseCsv } from '@/lib/shared/csvParser';
import { cn } from '@/lib/shared/utils';
import { WindowedList } from './lib/windowedList';

const ROW_HEIGHT = 28;

interface CsvTableViewerProps {
  body: string;
  /** `body` is only the start of a larger one. */
  partial?: boolean;
}

/**
 * Renders a CSV/TSV response as a scrollable table. Body rows are virtualised
 * (WindowedList) so a multi-thousand-row export doesn't blow up the DOM. The
 * header row is sticky and shares the same grid template as the body rows.
 */
export function CsvTableViewer({ body, partial = false }: CsvTableViewerProps) {
  const { headers, rows, truncated, totalRows } = useMemo(() => parseCsv(body), [body]);
  const columnCount = Math.max(headers.length, rows[0]?.length ?? 0);
  const gridTemplate = `2.5rem repeat(${Math.max(columnCount, 1)}, minmax(7rem, 1fr))`;

  if (headers.length === 0 && rows.length === 0) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sp-12 text-sp-dim font-mono">Could not parse CSV content</p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="flex-1 min-h-0">
        {/* One scroller for both axes: the header follows the columns sideways
            and the vertical scrollbar stays in view. */}
        <WindowedList<string[]>
          items={rows}
          itemHeight={ROW_HEIGHT}
          minWidth={`calc(2.5rem + ${Math.max(columnCount, 1)} * 7rem)`}
          header={
            <div
              className="grid bg-sp-solid border-b border-sp-line-strong"
              style={{ gridTemplateColumns: gridTemplate }}
            >
              <div className="px-2 py-1.5 text-sp-10-5 text-sp-dim font-mono">#</div>
              {headers.map((h, i) => (
                <div
                  key={i}
                  className="px-2 py-1.5 text-sp-11-5 text-sp-text font-mono font-medium truncate"
                  title={h}
                >
                  {h}
                </div>
              ))}
            </div>
          }
          renderItem={(row, index) => (
            <div
              className={cn('grid h-full items-center border-b border-sp-line hover:bg-sp-hover')}
              style={{ gridTemplateColumns: gridTemplate }}
            >
              <div className="px-2 text-sp-10-5 text-sp-dim font-mono tabular-nums">
                {index + 1}
              </div>
              {Array.from({ length: columnCount }).map((_, c) => (
                <div
                  key={c}
                  className="px-2 text-sp-11-5 text-sp-muted font-mono truncate"
                  title={row[c] ?? ''}
                >
                  {row[c] ?? ''}
                </div>
              ))}
            </div>
          )}
        />
      </div>

      <div className="shrink-0 px-3 py-1.5 border-t border-sp-line text-sp-10-5 text-sp-dim font-mono">
        {partial ? 'More than ' : ''}
        {totalRows.toLocaleString()} rows · {columnCount} columns
        {(truncated || partial) && ` · showing first ${rows.length.toLocaleString()}`}
      </div>
    </div>
  );
}

export default CsvTableViewer;
