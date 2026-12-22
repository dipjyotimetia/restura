'use client';

import * as TabsPrimitive from '@radix-ui/react-tabs';
import type { ComponentProps } from 'react';

import { cn } from '@/lib/shared/utils';

const Tabs = TabsPrimitive.Root;

const TabsList = ({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) => (
  <TabsPrimitive.List
    className={cn(
      // Same recessed track and raised lozenge as the spatial SubTabBar, so
      // Radix-tab surfaces (Kafka, MQTT, settings) match the protocol editors.
      'inline-flex h-9 max-w-full items-stretch gap-0.5 overflow-x-auto overflow-y-hidden no-scrollbar rounded-sp-pill bg-sp-surface-lo p-[3px]',
      className
    )}
    {...props}
  />
);

const TabsTrigger = ({ className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) => (
  <TabsPrimitive.Trigger
    className={cn(
      'relative inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap px-3 text-sp-13 font-medium text-sp-muted rounded-sp-btn transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent/40 disabled:pointer-events-none disabled:opacity-50',
      'hover:text-sp-text',
      // aria-selected, not data-state: an asChild wrapper (tooltip, menu) puts
      // its own data-state on the trigger and would hide the active style.
      'sp-tab aria-selected:text-sp-text',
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
