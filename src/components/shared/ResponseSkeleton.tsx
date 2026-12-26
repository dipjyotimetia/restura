import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { InFlightBar } from '@/components/shared/InFlightBar';
import { Skeleton } from '@/components/ui/skeleton';
import { Floater } from '@/components/ui/spatial';

/**
 * The response pane while a send is running: the same three bands as the response
 * itself (status row, tabs, body). Drawn at once, with no entry animation, or the
 * pane would be an empty hole for the first moments of every send.
 */
export function ResponseSkeleton() {
  return (
    <Floater
      radius="panel"
      elevation="float-lg"
      className="relative z-20 flex h-full flex-col overflow-hidden"
    >
      <span role="status" className="sr-only">
        Waiting for response
      </span>
      <div className="min-h-9 border-b border-sp-line">
        <InFlightBar />
      </div>
      <div
        aria-hidden="true"
        className="flex h-9 shrink-0 items-center gap-4 border-b border-sp-line px-4"
      >
        <Skeleton className="h-3.5 w-10 rounded-sp-chip" />
        <Skeleton className="h-3.5 w-14 rounded-sp-chip" />
        <Skeleton className="h-3.5 w-14 rounded-sp-chip" />
        <Skeleton className="h-3.5 w-14 rounded-sp-chip" />
      </div>
      <CodeEditorSkeleton className="flex-1" />
    </Floater>
  );
}
