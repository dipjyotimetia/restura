'use client';

import * as TabsPrimitive from '@radix-ui/react-tabs';
import type { ComponentProps } from 'react';

import { cn } from '@/lib/shared/utils';

const Tabs = TabsPrimitive.Root;

const TabsList = ({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) => (
  <TabsPrimitive.List
    className={cn(
      // Visually identical to the spatial SubTabBar (UX review 2026-12-05): the
      // same sp-line rule, overflow scrolling and accent underline, so Radix-tab
      // surfaces (Kafka, MQTT, settings panels) match the protocol editors.
      'inline-flex h-9 max-w-full items-stretch gap-0 overflow-x-auto overflow-y-hidden no-scrollbar border-b border-sp-line bg-transparent px-0',
      className
    )}
    {...props}
  />
);

const TabsTrigger = ({ className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) => (
  <TabsPrimitive.Trigger
    className={cn(
      'relative inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap h-9 px-3 text-sp-13 font-medium text-sp-muted rounded-t-sp-btn transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent/40 disabled:pointer-events-none disabled:opacity-50',
      'hover:text-sp-text',
      // aria-selected, not data-state: an asChild wrapper (tooltip, menu) puts
      // its own data-state on the trigger and would hide the active style.
      'aria-selected:text-sp-text aria-selected:font-semibold',
      "aria-selected:after:absolute aria-selected:after:bottom-0 aria-selected:after:left-2 aria-selected:after:right-2 aria-selected:after:h-0.5 aria-selected:after:bg-sp-accent aria-selected:after:rounded-full aria-selected:after:content-['']",
      className
    )}
    {...props}
  />
);

const TabsContent = ({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) => (
  <TabsPrimitive.Content
    className={cn(
      'mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 data-[state=active]:animate-in data-[state=active]:fade-in-0 data-[state=inactive]:animate-out data-[state=inactive]:fade-out-0',
      className
    )}
    {...props}
  />
);

export { Tabs, TabsContent, TabsList, TabsTrigger };
