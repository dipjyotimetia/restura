'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { type LucideIcon, X } from 'lucide-react';
import {
  type ComponentPropsWithoutRef,
  type ComponentRef,
  forwardRef,
  type HTMLAttributes,
} from 'react';

import { cn } from '@/lib/shared/utils';

export const Dialog = DialogPrimitive.Root;

export const DialogTrigger = DialogPrimitive.Trigger;

export const DialogPortal = DialogPrimitive.Portal;

export const DialogClose = DialogPrimitive.Close;

export const DialogOverlay = forwardRef<
  ComponentRef<typeof DialogPrimitive.Overlay>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
      className
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

export const DialogContent = forwardRef<
  ComponentRef<typeof DialogPrimitive.Content>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, children, style, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    {/* Spatial Depth dialog surface — solid sp-surface-hi (NOT frosted glass):
        matches the Settings / Environments / Import hub surfaces so every dialog
        reads as one system. */}
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        // Overlay shadow is theme-aware (shadow-overlay, light-dark()), so the
        // light theme gets no black halo.
        'fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto translate-x-[-50%] translate-y-[-50%] gap-4 rounded-sp-window border border-sp-line-strong bg-sp-surface-hi p-6 shadow-overlay duration-150 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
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
    </DialogPrimitive.Content>
  </DialogPortal>
));
DialogContent.displayName = DialogPrimitive.Content.displayName;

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
DialogHeader.displayName = 'DialogHeader';

export const DialogFooter = ({ className, ...props }: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', className)}
    {...props}
  />
);
DialogFooter.displayName = 'DialogFooter';

export const DialogTitle = forwardRef<
  ComponentRef<typeof DialogPrimitive.Title>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('text-sp-16 font-semibold leading-tight text-sp-text', className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

export const DialogDescription = forwardRef<
  ComponentRef<typeof DialogPrimitive.Description>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn('text-sp-12-5 text-sp-muted', className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;
