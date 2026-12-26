import { CheckCircle2, Clock, MinusCircle, XCircle } from 'lucide-react';
import { RequestChip } from '@/components/ui/spatial';
import { plural } from '@/lib/shared/plural';
import { cn } from '@/lib/shared/utils';
import type { CollectionRequestResult } from '../lib/collectionRunner';

/** A finished request, or one that waits for its turn. */
export type RunRow = Omit<CollectionRequestResult, 'status'> & {
  status: CollectionRequestResult['status'] | 'pending';
};

function StatusIcon({ status }: { status: RunRow['status'] }) {
  switch (status) {
    case 'success':
      return <CheckCircle2 className="h-4 w-4 text-success" />;
    case 'failed':
      return <XCircle className="h-4 w-4 text-danger" />;
    case 'skipped':
      return <MinusCircle className="h-4 w-4 text-warning" />;
    default:
      return <Clock className="h-4 w-4 text-muted-foreground" />;
  }
}

/** One request of a run in the runner dialog, with why it failed or did not finish. */
export function RunResultRow({
  result: r,
  showIteration,
}: {
  result: RunRow;
  showIteration: boolean;
}) {
  const passed = r.assertions.filter((a) => a.passed && !a.skipped).length;
  const skipped = r.assertions.filter((a) => a.skipped).length;
  const allPassed = passed + skipped === r.assertions.length;
  return (
    <div className="px-3 py-2 space-y-1">
      <div className="flex items-center gap-2 text-xs">
        <StatusIcon status={r.status} />
        <RequestChip {...(r.chip ?? { type: r.protocol })} fallback={r.protocol.toUpperCase()} />
        <span className="min-w-0 flex-1 truncate" title={r.itemName}>
          {r.itemName}
        </span>
        {r.assertions.length > 0 && (
          <span
            className={cn(
              'text-sp-11 tabular-nums',
              allPassed ? 'text-muted-foreground' : 'text-danger'
            )}
          >
            {allPassed
              ? `${plural(passed, 'test')} passed`
              : `${passed} of ${r.assertions.length} tests passed`}
            {skipped > 0 && `, ${skipped} skipped`}
          </span>
        )}
        {showIteration ? (
          <span className="text-sp-11 text-muted-foreground">#{r.iteration + 1}</span>
        ) : null}
        <span className="w-16 text-right font-mono text-sp-11 text-muted-foreground tabular-nums">
          {r.durationMs != null && `${r.durationMs}ms`}
        </span>
        <span className="w-10 text-right">
          {r.httpStatus != null && (
            <span
              className={cn(
                'font-mono text-sp-11 font-bold px-1 py-0.5 rounded-sp-chip',
                r.status === 'success' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'
              )}
            >
              {r.httpStatus}
            </span>
          )}
        </span>
      </div>
      {r.skippedReason && <p className="pl-6 text-sp-11 text-warning">{r.skippedReason}</p>}
      {r.error && <p className="pl-6 text-sp-11 text-danger break-words">{r.error}</p>}
    </div>
  );
}
