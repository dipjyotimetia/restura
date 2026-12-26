import type { ReactNode } from 'react';
import { cn } from '@/lib/shared/utils';

interface AdminTableColumn {
  label: string;
  /** Right-aligned, so digits line up. */
  numeric?: boolean;
}

/** A plain, scrolling table of broker facts: no borders, one header row. */
export function AdminTable({
  columns,
  rows,
}: {
  columns: readonly AdminTableColumn[];
  rows: ReadonlyArray<{ key: string; cells: readonly ReactNode[] }>;
}) {
  return (
    <div className="max-h-56 min-w-0 flex-1 overflow-auto">
      <table className="w-full text-sp-12 tabular-nums">
        <thead className="text-sp-muted">
          <tr>
            {columns.map((column) => (
              <th
                key={column.label}
                className={cn(
                  'py-0.5 pr-4 font-normal',
                  column.numeric ? 'text-right' : 'text-left'
                )}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="text-sp-text">
          {rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, index) => (
                <td
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells follow the fixed columns
                  key={index}
                  className={cn('py-0.5 pr-4', columns[index]?.numeric && 'text-right')}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
