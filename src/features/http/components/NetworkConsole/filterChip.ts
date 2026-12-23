import { cn } from '@/lib/shared/utils';

/** Toggle chip used by the filter rows of every console tab. */
export const filterChip = (active: boolean) =>
  cn(
    'text-sp-11 font-mono h-6 pointer-coarse:h-8 px-1.5 rounded-sp-chip border transition-colors',
    active
      ? 'sp-lozenge border-transparent text-sp-text'
      : 'border-transparent text-muted-foreground hover:bg-sp-hover hover:text-foreground'
  );
