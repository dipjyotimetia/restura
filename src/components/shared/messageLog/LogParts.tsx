import type { ReactNode } from 'react';
import { Floater } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';

/** The pane of counters between a streaming client's address bar and its log. */
export function StreamStats({ children }: { children: ReactNode }) {
  return (
    <Floater
      radius="pill"
      className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 min-h-9 px-3 py-1.5"
    >
      {children}
    </Floater>
  );
}

/** Tinted chip that opens a log row: direction, event name. `color` is a CSS colour. */
export function LogTag({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span
      className="inline-flex h-5 max-w-full items-center justify-self-start rounded-sp-chip px-1.5 font-mono text-sp-10 font-semibold"
      style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}
    >
      <span className="truncate">{children}</span>
    </span>
  );
}

/** Insets each `LogRows` chunk, so a rounded row lines up with the px-3 header. */
export const LOG_CHUNK_INSET = 'px-1.5';

/** One message in a log table. Pair with the client's grid-template class. */
export function logRowClass(selected = false): string {
  return cn(
    'grid w-full items-center gap-3 rounded-sp-btn px-1.5 py-1.5 text-left transition-colors sp-stream-row',
    selected ? 'bg-sp-active' : 'hover:bg-sp-hover'
  );
}

/** Centred, quiet line for a log or detail pane with nothing to show. */
export function LogEmpty({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-24 flex-col items-center justify-center gap-3 px-6 py-4 text-center font-sans text-sp-12 text-sp-muted">
      {icon && (
        <span className="flex size-10 items-center justify-center rounded-full border border-sp-line bg-sp-surface-lo">
          {icon}
        </span>
      )}
      <p>{children}</p>
    </div>
  );
}
