import type * as React from 'react';
import { cn } from '@/lib/shared/utils';

export interface StatProps extends React.HTMLAttributes<HTMLDivElement> {
  label: string;
  value: React.ReactNode;
  align?: 'left' | 'right';
  /** Label and value on one line, for bars where height is scarce. */
  inline?: boolean;
  /** Extra classes for the label, e.g. to hide it visually in a narrow pane. */
  labelClassName?: string | undefined;
  ref?: React.Ref<HTMLDivElement>;
}

export function Stat({
  label,
  value,
  align = 'left',
  inline = false,
  labelClassName,
  className,
  ref,
  ...props
}: StatProps) {
  return (
    <div
      ref={ref}
      className={cn(
        inline ? 'flex items-baseline gap-1.5' : 'flex flex-col gap-0.5',
        align === 'right' && !inline && 'items-end',
        className
      )}
      {...props}
    >
      <span className={cn('sp-label whitespace-nowrap', labelClassName)}>{label}</span>
      <span className="font-mono font-medium text-sp-12 text-sp-text tabular-nums whitespace-nowrap">
        {value}
      </span>
    </div>
  );
}
Stat.displayName = 'Stat';
