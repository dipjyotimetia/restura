'use client';

import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ComponentProps } from 'react';

import { isReturningFocus } from '@/components/ui/returnFocus';
import { cn } from '@/lib/shared/utils';

const TooltipProvider = TooltipPrimitive.Provider;

const Tooltip = TooltipPrimitive.Root;

/** Opens on hover and on keyboard focus, but not on focus that a closed dialog gave back. */
const TooltipTrigger = ({ onFocus, ...props }: ComponentProps<typeof TooltipPrimitive.Trigger>) => (
  <TooltipPrimitive.Trigger
    {...props}
    onFocus={(event) => {
      onFocus?.(event);
      if (isReturningFocus()) event.preventDefault();
    }}
  />
);

/** Portal for tooltips inside clipped containers (menus, scroll areas). */
const TooltipPortal = TooltipPrimitive.Portal;

const TooltipContent = ({
  className,
  sideOffset = 4,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Content>) => (
  <TooltipPrimitive.Content
    sideOffset={sideOffset}
    className={cn(
      'z-50 overflow-hidden rounded-sp-card border border-sp-line-strong sp-menu px-3 py-1.5 text-xs text-foreground shadow-elevation-2 animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
      className
    )}
    {...props}
  />
);

export { Tooltip, TooltipContent, TooltipPortal, TooltipProvider, TooltipTrigger };
