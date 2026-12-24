import { useCallback, useRef } from 'react';

/**
 * Runs a menu item's action once its Radix menu has closed. While it closes, the
 * menu holds the focus and then gives it back to its trigger, so a field that the
 * action shows (a rename box) would never keep it. Pass `onCloseAutoFocus` to the
 * menu's content and wrap such an action in `afterClose`.
 */
export function useAfterMenuClose() {
  const pending = useRef<(() => void) | null>(null);
  const afterClose = useCallback((action: () => void) => {
    pending.current = action;
  }, []);
  const onCloseAutoFocus = useCallback((event: Event) => {
    const action = pending.current;
    if (!action) return;
    pending.current = null;
    event.preventDefault();
    action();
  }, []);
  return { afterClose, onCloseAutoFocus };
}

/** Ref for a rename box: focused with its text selected as soon as it appears. */
export function focusAndSelect(input: HTMLInputElement | null): void {
  input?.focus();
  input?.select();
}
