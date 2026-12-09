/**
 * Modal-awareness for global keyboard shortcuts. App-level shortcuts (send,
 * save, tab switching) must not act on the workspace behind an open modal.
 *
 * Radix dialogs render `role="dialog"`/`role="alertdialog"` with
 * `data-state="open"`. Radix popovers also use `role="dialog"` but are
 * non-modal; they sit inside a `[data-radix-popper-content-wrapper]`, so
 * those are excluded.
 */

const DIALOG_SELECTOR = '[role="dialog"],[role="alertdialog"]';
const POPPER_SELECTOR = '[data-radix-popper-content-wrapper]';

function isModalElement(el: Element): boolean {
  return el.closest(POPPER_SELECTOR) === null;
}

/** True when the keyboard event originated inside a modal dialog. */
export function isEventInsideModal(e: Event): boolean {
  const target = e.target;
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  const dialog = target.closest(DIALOG_SELECTOR);
  return dialog !== null && isModalElement(dialog);
}

/** True when any modal dialog is currently open in the document. */
export function isModalOpen(): boolean {
  if (typeof document === 'undefined') return false;
  const open = document.querySelectorAll(
    '[role="dialog"][data-state="open"],[role="alertdialog"][data-state="open"]'
  );
  for (const el of open) if (isModalElement(el)) return true;
  return false;
}
