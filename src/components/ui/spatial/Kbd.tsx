import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '@/lib/shared/utils';

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  size?: 'xs' | 'sm';
}

/**
 * Spatial Depth keyboard chip — the one Kbd component. Renders a semantic
 * `<kbd>`; `src/components/ui/kbd.tsx` re-exports this for older importers.
 */
export const Kbd = forwardRef<HTMLElement, KbdProps>(
  ({ className, size = 'sm', children, ...props }, ref) => {
    return (
      <kbd
        ref={ref}
        className={cn(
          'inline-flex select-none items-center justify-center font-mono font-medium uppercase tabular-nums',
          'border border-sp-line bg-sp-surface-lo text-sp-muted',
          // Touch screens have no shortcuts to show.
          'pointer-coarse:hidden',
          size === 'xs'
            ? 'h-4 min-w-[16px] px-1 text-sp-9 rounded-sp-pill'
            : 'h-5 min-w-[20px] px-1.5 text-sp-11 rounded-sp-chip',
          className
        )}
        {...props}
      >
        {children}
      </kbd>
    );
  }
);
Kbd.displayName = 'Kbd';
