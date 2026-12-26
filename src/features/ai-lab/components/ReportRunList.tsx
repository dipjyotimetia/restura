import { Floater } from '@/components/ui/spatial';
import { formatRelativeTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import { type AiLabReportEnvelope, reportChipState } from '../run-engine/reportEnvelope';
import { ShowMore, useShowMore } from './ShowMore';
import { StatusChip } from './StatusChip';

interface ReportRunListProps {
  reports: AiLabReportEnvelope[];
  selectedId?: string;
  onSelect: (reportId: string) => void;
}

/** Master pane for the persisted and in-memory evaluation reports. */
export function ReportRunList({ reports, selectedId, onSelect }: ReportRunListProps) {
  const { shown, hidden, showMore } = useShowMore(reports, 20);
  return (
    <Floater className="relative mr-3 flex min-h-0 flex-1 flex-col gap-1 overflow-auto p-2 [&>*]:shrink-0">
      {shown.map((report) => (
        <button
          type="button"
          key={report.id}
          aria-current={selectedId === report.id ? 'true' : undefined}
          onClick={() => onSelect(report.id)}
          className={cn(
            'w-full rounded-sp-btn px-2.5 py-2 text-left transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent',
            selectedId === report.id ? 'bg-sp-active' : 'hover:bg-sp-hover'
          )}
        >
          <span className="block truncate text-sp-13 text-sp-text">{report.name}</span>
          <span className="mt-0.5 flex flex-wrap items-baseline gap-x-3 text-sp-11 text-sp-muted">
            <span className="shrink-0">{formatRelativeTime(report.startedAt)}</span>
            <StatusChip state={reportChipState(report)} reason={report.statusReason} />
          </span>
        </button>
      ))}
      <ShowMore hidden={hidden} onClick={showMore} />
    </Floater>
  );
}
