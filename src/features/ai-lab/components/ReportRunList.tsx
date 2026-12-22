import { Floater } from '@/components/ui/spatial';
import { formatRelativeTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import { type AiLabReportEnvelope, reportChipState } from '../run-engine/reportEnvelope';
import { StatusChip } from './StatusChip';

interface ReportRunListProps {
  reports: AiLabReportEnvelope[];
  selectedId?: string;
  onSelect: (reportId: string) => void;
}

function reportCount(report: AiLabReportEnvelope): string {
  switch (report.kind) {
    case 'eval':
      return `${report.payload.cells.length}/${report.payload.totalCells}`;
    case 'agent-suite':
      return `${report.payload.summary.passed}/${report.payload.summary.total}`;
    case 'arena': {
      const scored = report.payload.matches.filter((m) => m.winner !== 'error').length;
      return `${scored}/${report.payload.matches.length}`;
    }
  }
}

/** Master pane for the persisted and in-memory evaluation reports. */
export function ReportRunList({ reports, selectedId, onSelect }: ReportRunListProps) {
  return (
    <Floater className="relative mr-3 flex min-h-0 flex-1 flex-col gap-1 overflow-auto p-2 [&>*]:shrink-0">
      {reports.map((report) => (
        <button
          type="button"
          key={report.id}
          onClick={() => onSelect(report.id)}
          className={cn(
            'w-full rounded-sp-btn px-2.5 py-2 text-left transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent',
            selectedId === report.id ? 'bg-sp-active' : 'hover:bg-sp-hover'
          )}
        >
          <div className="truncate text-sp-13 text-sp-text">{report.name}</div>
          <div className="mt-0.5 truncate text-sp-11 text-sp-muted">
            {formatRelativeTime(report.startedAt)}
            {report.kind === 'eval' && report.payload.datasetName
              ? ` · ${report.payload.datasetName}`
              : report.kind === 'agent-suite'
                ? ' · Agent suite'
                : report.kind === 'arena'
                  ? ` · ${report.payload.modelKeys.length} models`
                  : ''}
          </div>
          <div className="mt-1 flex items-center justify-between">
            <StatusChip
              state={reportChipState(report)}
              {...(report.statusReason
                ? { label: `${report.status}: ${report.statusReason}` }
                : {})}
            />
            <span className="text-sp-11 text-sp-muted tabular-nums">{reportCount(report)}</span>
          </div>
        </button>
      ))}
    </Floater>
  );
}
