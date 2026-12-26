import { cn } from '@/lib/shared/utils';

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('rounded-md bg-sp-hover motion-safe:animate-pulse', className)} {...props} />
  );
}

export { Skeleton };
