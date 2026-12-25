'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { type LucideIcon, X } from 'lucide-react';
import type { ComponentProps, HTMLAttributes } from 'react';

import { cn } from '@/lib/shared/utils';
import { ReturnFocusDialogContent } from './returnFocus';

export const Dialog = DialogPrimitive.Root;

export const DialogTrigger = DialogPrimitive.Trigger;

export const DialogPortal = DialogPrimitive.Portal;

export const DialogClose = DialogPrimitive.Close;

export const DialogOverlay = ({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Overlay>) => (
  <DialogPrimitive.Overlay
    className={cn(
      'fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
      className
    )}
    {...props}
  />
);

export const DialogContent = ({
  className,
  children,
  style,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content>) => (
  <DialogPortal>
    <DialogOverlay />
    {/* Every dialog is the same frosted overlay (.sp-overlay). */}
    <ReturnFocusDialogContent
      className={cn(
        'fixed left-[50%] top-[50%] z-50 grid grid-cols-[minmax(0,1fr)] w-[calc(100%-1rem)] max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto translate-x-[-50%] translate-y-[-50%] gap-4 rounded-sp-window sp-overlay p-6 duration-150 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
        className
      )}
      {...(style ? { style } : {})}
      {...props}
    >
      {children}
      <DialogPrimitive.Close className="absolute right-4 top-4 inline-flex size-7 items-center justify-center rounded-sp-btn text-sp-muted transition-colors hover:bg-sp-hover hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent disabled:pointer-events-none">
        <X className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    </ReturnFocusDialogContent>
  </DialogPortal>
);

/** Icon colour per tone. The tile behind the icon is a flat surface step in
 *  every tone; warning/danger keep their icon colour so severity still reads. */
const DIALOG_HEADER_TONES = {
  accent: { icon: 'text-sp-accent' },
  warning: { icon: 'text-warning' },
  danger: { icon: 'text-danger' },
} as const;

interface DialogHeaderProps extends HTMLAttributes<HTMLDivElement> {
  /** When set, renders the icon-badge header (flat surface tile
   *  + title/description column) used by the Settings / Environments / Import
   *  hubs. Omit for a plain left-aligned title block. */
  icon?: LucideIcon;
  /** Badge tint. Default 'accent' (blue). Use 'warning'/'danger' on caution or
   *  destructive dialogs so the unified chrome keeps severity legible. */
  tone?: keyof typeof DIALOG_HEADER_TONES;
}

export const DialogHeader = ({
  className,
  icon: Icon,
  tone = 'accent',
  children,
  ...props
}: DialogHeaderProps) => {
  if (Icon) {
    const { icon } = DIALOG_HEADER_TONES[tone];
    return (
      <div className={cn('flex items-start gap-3 text-left', className)} {...props}>
        <div
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-sp-btn border border-sp-line bg-sp-surface-lo"
        >
          <Icon size={16} className={icon} />
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 leading-tight">{children}</div>
      </div>
    );
  }
  return (
    <div className={cn('flex flex-col space-y-1.5 text-left', className)} {...props}>
      {children}
    </div>
  );
};

export const DialogFooter = ({ className, ...props }: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn('flex flex-col-reverse sm:flex-row gap-2 sm:justify-end', className)}
    {...props}
  />
);

export const DialogTitle = ({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Title>) => (
  <DialogPrimitive.Title
    className={cn(
      'text-sp-16 font-semibold leading-tight text-sp-text [overflow-wrap:anywhere]',
      className
    )}
    {...props}
  />
);

export const DialogDescription = ({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) => (
  <DialogPrimitive.Description
    className={cn('text-sp-12-5 text-sp-muted [overflow-wrap:anywhere]', className)}
    {...props}
  />
);
