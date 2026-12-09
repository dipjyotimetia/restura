'use client';

import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from '@/lib/shared/utils';

const badgeVariants = cva(
  'inline-flex items-center rounded border px-1.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2',
  {
    variants: {
      variant: {
        default:
          'border-transparent bg-sp-accent-fill text-primary-foreground hover:bg-sp-accent-fill/85',
        secondary:
          'border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80',
        destructive:
          'border-transparent bg-destructive-fill text-destructive-foreground hover:bg-destructive-fill/85',
        outline: 'text-foreground',
        success: 'border-transparent bg-success/15 text-success hover:bg-success/25',
        warning: 'border-transparent bg-warning/15 text-warning hover:bg-warning/25',
        info: 'border-transparent bg-info/15 text-info hover:bg-info/25',
        get: 'border-transparent bg-method-get/15 text-method-get font-mono text-[10px] font-bold uppercase',
        post: 'border-transparent bg-method-post/15 text-method-post font-mono text-[10px] font-bold uppercase',
        put: 'border-transparent bg-method-put/15 text-method-put font-mono text-[10px] font-bold uppercase',
        delete:
          'border-transparent bg-method-delete/15 text-method-delete font-mono text-[10px] font-bold uppercase',
        patch:
          'border-transparent bg-method-patch/15 text-method-patch font-mono text-[10px] font-bold uppercase',
        options:
          'border-transparent bg-method-options/15 text-method-options font-mono text-[10px] font-bold uppercase',
        head: 'border-transparent bg-method-head/15 text-method-head font-mono text-[10px] font-bold uppercase',
        mono: 'border border-sp-line bg-sp-surface-hi text-foreground font-mono text-[10px]',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
