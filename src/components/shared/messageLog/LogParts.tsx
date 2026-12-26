import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Floater } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';

/** Coloured word that opens a log row, e.g. "Sent". `color` is a CSS colour. */
export function LogTag({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="truncate font-sans text-sp-12 font-medium" style={{ color }}>
      {children}
    </span>
  );
}

const DIRECTIONS = {
  sent: { label: 'Sent', color: 'var(--color-proto-ws)' },
  received: { label: 'Received', color: 'var(--color-success)' },
  ack: { label: 'Ack', color: 'var(--color-warning)' },
  system: { label: 'System', color: 'var(--sp-text-muted)' },
} as const;

/** Which way a row went. The same four words in every streaming client. */
export function DirectionTag({ direction }: { direction: keyof typeof DIRECTIONS }) {
  const { label, color } = DIRECTIONS[direction];
  return <LogTag color={color}>{label}</LogTag>;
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

/** The selected row in full, beside the log. Rendered only while a row is selected. */
export function LogDetail({
  label,
  meta,
  onClose,
  children,
  footer,
}: {
  /** Names the pane and its close button, e.g. "Selected message". */
  label: string;
  /** Facts that fit one line: time, size, event name. */
  meta: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Floater
      role="region"
      aria-label={label}
      radius="panel"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1 text-sp-12 text-sp-muted">
        {meta}
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${label.toLowerCase()}`}
          title="Close"
          className="ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded-sp-btn text-sp-muted hover:bg-sp-hover hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto px-3 pb-3">{children}</div>
      {footer}
    </Floater>
  );
}

/** A payload in a `LogDetail`: wrapped, selectable, no frame of its own. */
export function LogPayload({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <pre
      {...(label ? { 'aria-label': label } : {})}
      className="whitespace-pre-wrap font-mono text-sp-12 text-sp-text [overflow-wrap:anywhere]"
    >
      {children}
    </pre>
  );
}
