import { cn } from '@/lib/shared/utils';

/** Toggle chip used by the filter rows of every console tab. */
export const filterChip = (active: boolean) =>
  cn(
    'text-sp-11 h-6 pointer-coarse:h-8 px-2 rounded-sp-chip transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
    active
      ? 'sp-lozenge text-sp-text'
      : 'text-muted-foreground hover:bg-sp-hover hover:text-foreground'
  );
