'use client';

import { type ReactNode, useEffect, useEffectEvent, useId, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';

interface InlineConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The question, e.g. "Delete 3 cookies?" */
  title: string;
  /** What is lost. Leave out when the title says it all. */
  description?: string | undefined;
  /** A choice that belongs to the question, e.g. a labelled checkbox. */
  children?: ReactNode;
  /** The exact action, e.g. "Delete cookies". */
  confirmText: string;
  cancelText?: string | undefined;
  onConfirm: () => void;
  variant?: 'default' | 'destructive' | undefined;
  className?: string | undefined;
}

/**
 * A confirmation inside the dialog or drawer that asked for it, because a modal
 * never opens on top of another modal. Same props as `ConfirmDialog`, which stays
 * the choice on the page itself. Focus starts on Cancel, and Escape cancels the
 * question without closing the dialog around it.
 */
export function InlineConfirm(props: InlineConfirmProps) {
  return props.open ? <OpenInlineConfirm {...props} /> : null;
}

function OpenInlineConfirm({
  onOpenChange,
  title,
  description,
  children,
  confirmText,
  cancelText = 'Cancel',
  onConfirm,
  variant = 'default',
  className,
}: InlineConfirmProps) {
  const titleId = useId();
  const descriptionId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancel = useEffectEvent(() => onOpenChange(false));

  useEffect(() => {
    const opener = document.activeElement;
    cancelRef.current?.focus();
    // On window, ahead of the dialog's own capture listener on document.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <div
      role="alertdialog"
      aria-labelledby={titleId}
      {...(description ? { 'aria-describedby': descriptionId } : {})}
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-sp-card bg-sp-surface-lo px-3 py-2.5',
        className
      )}
    >
      <div className="min-w-0 flex-1 basis-60 space-y-0.5">
        <p id={titleId} className="text-sp-13 font-medium text-sp-text [overflow-wrap:anywhere]">
          {title}
        </p>
        {description && (
          <p id={descriptionId} className="text-sp-12 text-sp-muted [overflow-wrap:anywhere]">
            {description}
          </p>
        )}
        {children}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Button ref={cancelRef} variant="outline" size="sm" onClick={() => onOpenChange(false)}>
          {cancelText}
        </Button>
        <Button
          variant={variant === 'destructive' ? 'destructive' : 'default'}
          size="sm"
          onClick={() => {
            onConfirm();
            onOpenChange(false);
          }}
        >
          {confirmText}
        </Button>
      </div>
    </div>
  );
}
