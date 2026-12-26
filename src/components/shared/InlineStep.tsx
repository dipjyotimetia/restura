import { type ReactNode, useEffect, useEffectEvent, useRef } from 'react';
import { cn } from '@/lib/shared/utils';

/**
 * A short form or choice inside the dialog or drawer that asked for it, because a
 * modal never opens on top of another modal. Focus moves into it and back, and
 * Escape leaves the step without closing the dialog around it. A plain yes or no
 * is an `InlineConfirm`.
 */
export function InlineStep({
  label,
  onCancel,
  className,
  children,
}: {
  /** Names the group for assistive technology. */
  label: string;
  onCancel: () => void;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLFieldSetElement>(null);
  const cancel = useEffectEvent(onCancel);
  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.querySelector<HTMLElement>('input, button')?.focus();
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
    <fieldset
      ref={ref}
      aria-label={label}
      className={cn(
        'min-w-0 space-y-3 rounded-sp-card bg-sp-surface-lo p-3 text-sp-12 text-sp-muted',
        className
      )}
    >
      {children}
    </fieldset>
  );
}
