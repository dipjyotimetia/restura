import type { ReactNode } from 'react';
import { Scale, Stagger, StaggerItem } from '@/components/ui/motion';
import { Skeleton } from '@/components/ui/skeleton';
import { Floater } from '@/components/ui/spatial';

/** `header` sits above the placeholder, inside the same pane (e.g. the in-flight bar). */
export function ResponseSkeleton({ header }: { header?: ReactNode }) {
  return (
    <Scale className="h-full flex flex-col relative z-20">
      <span role="status" aria-label="Waiting for response" className="sr-only">
        Waiting for response
      </span>
      <Floater radius="panel" elevation="float-lg" className="h-full flex flex-col overflow-hidden">
        {header}
        <div className="flex items-center gap-4 px-3 py-2.5 border-b border-sp-line">
          <Skeleton className="h-7 w-28 rounded-sp-btn bg-sp-hover" />
          <div className="h-5 w-px bg-sp-line" />
          <Skeleton className="h-5 w-20 rounded-sp-chip bg-sp-hover" />
          <div className="h-5 w-px bg-sp-line" />
          <Skeleton className="h-5 w-16 rounded-sp-chip bg-sp-hover" />
        </div>
        <div className="flex-1 p-3">
          <Stagger className="space-y-2 font-mono text-sm">
            <StaggerItem>
              <Skeleton className="h-3.5 w-12 rounded-sp-chip bg-sp-hover" />
            </StaggerItem>
            <StaggerItem className="pl-4 space-y-2">
              <Skeleton className="h-3.5 w-3/4 rounded-sp-chip bg-sp-hover" />
              <Skeleton className="h-3.5 w-1/2 rounded-sp-chip bg-sp-hover" />
              <div className="pl-4 space-y-2">
                <Skeleton className="h-3.5 w-2/3 rounded-sp-chip bg-sp-hover" />
                <Skeleton className="h-3.5 w-4/5 rounded-sp-chip bg-sp-hover" />
                <Skeleton className="h-3.5 w-1/3 rounded-sp-chip bg-sp-hover" />
              </div>
              <Skeleton className="h-3.5 w-2/5 rounded-sp-chip bg-sp-hover" />
            </StaggerItem>
            <StaggerItem>
              <Skeleton className="h-3.5 w-8 rounded-sp-chip bg-sp-hover" />
            </StaggerItem>
          </Stagger>
        </div>
      </Floater>
    </Scale>
  );
}
