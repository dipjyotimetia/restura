import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/shared/utils';

export function CodeEditorSkeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn('rounded-sp-card border border-sp-line p-3 space-y-2 bg-sp-code', className)}
    >
      <Skeleton className="h-3.5 w-3/4 rounded-sp-chip bg-sp-hover" />
      <Skeleton className="h-3.5 w-1/2 rounded-sp-chip bg-sp-hover" />
      <Skeleton className="h-3.5 w-2/3 rounded-sp-chip bg-sp-hover" />
      <Skeleton className="h-3.5 w-4/5 rounded-sp-chip bg-sp-hover" />
    </div>
  );
}
