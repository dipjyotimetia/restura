'use client';

import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { type ComponentProps, useEffect, useId, useState } from 'react';

/**
 * Closing a dialog gives the focus back to where it was. Radix only does that
 * for a dialog with its own trigger; ours are mostly opened by state (a
 * shortcut, a menu item), and it dropped the focus on <body>.
 */

const MENU = '[role="menu"]';
const MARKER = 'data-return-focus';

let returning = false;
/** True while a dialog that closed gives the focus back: nothing should pop up for it. */
export const isReturningFocus = (): boolean => returning;

/** Openers of the dialogs that are open now, nearest first. */
const openersOf = new Map<string, HTMLElement[]>();

/** Last element focused outside a menu: a menu item is gone once it is chosen. */
let lastOutsideMenu: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener(
    'focusin',
    ({ target }) => {
      if (target instanceof HTMLElement && !target.closest(MENU)) lastOutsideMenu = target;
    },
    true
  );
}

function findOpeners(): HTMLElement[] {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return [];
  const openers = [active];
  const menu = active.closest(MENU);
  if (menu) {
    const trigger = document.getElementById(menu.getAttribute('aria-labelledby') ?? '');
    if (trigger) openers.push(trigger);
    if (lastOutsideMenu) openers.push(lastOutsideMenu);
  }
  // Opened from a dialog that may close itself (the command palette): fall back
  // to that dialog's own openers.
  const parent = (openers.at(-1) ?? active).closest(`[${MARKER}]`)?.getAttribute(MARKER);
  return [...openers, ...(openersOf.get(parent ?? '') ?? [])];
}

function useReturnFocus(onCloseAutoFocus: ((event: Event) => void) | undefined) {
  const id = useId();
  // Read while rendering: an autoFocus field takes the focus on commit.
  const [openers] = useState(findOpeners);
  useEffect(() => {
    openersOf.set(id, openers);
    return () => void openersOf.delete(id);
  }, [id, openers]);

  return {
    [MARKER]: id,
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      // Something else took the focus on purpose, e.g. the next dialog.
      const active = document.activeElement;
      if (active && active !== document.body) {
        event.preventDefault();
        return;
      }
      const opener = openers.find((element) => element.isConnected);
      if (!opener) return;
      event.preventDefault();
      returning = true;
      opener.focus({ preventScroll: true });
      returning = false;
    },
  };
}

/** `DialogPrimitive.Content` that returns the focus. Use it for every dialog. */
export const ReturnFocusDialogContent = ({
  onCloseAutoFocus,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content>) => (
  <DialogPrimitive.Content {...props} {...useReturnFocus(onCloseAutoFocus)} />
);

/** The same for `AlertDialogPrimitive.Content`. */
export const ReturnFocusAlertDialogContent = ({
  onCloseAutoFocus,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Content>) => (
  <AlertDialogPrimitive.Content {...props} {...useReturnFocus(onCloseAutoFocus)} />
);
