import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/shared/utils';

const LINES = ['w-3/4', 'w-1/2', 'w-2/3', 'w-4/5'];

/**
 * Lines of code for as long as an editor or a response is on its way. The editor's
 * chunk, Monaco itself and a pending response all show these same lines, so one
 * load never flashes through several placeholders.
 */
export function CodeEditorSkeleton({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn('h-full w-full space-y-2 bg-sp-code p-3', className)}>
      {LINES.map((width) => (
        <Skeleton key={width} className={cn('h-3.5 rounded-sp-chip', width)} />
      ))}
    </div>
  );
}
