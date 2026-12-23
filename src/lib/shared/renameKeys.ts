import type { KeyboardEvent } from 'react';
import { isKeyPress } from './ime';

interface RenameKeyActions {
  commit: () => void;
  cancel: () => void;
  /** The element to focus afterwards; looked up once the field is gone. */
  focusTarget: () => HTMLElement | null | undefined;
}

/**
 * Keys of an inline rename field: Enter commits, Escape cancels, and no key
 * reaches the row or tab around it. The field unmounts on both, which would
 * drop keyboard focus to the page body, so it moves to `focusTarget` unless
 * something else took it meanwhile.
 */
export function handleRenameKeys(
  event: KeyboardEvent<HTMLInputElement>,
  { commit, cancel, focusTarget }: RenameKeyActions
): void {
  event.stopPropagation();
  if (isKeyPress(event, 'Enter')) commit();
  else if (isKeyPress(event, 'Escape')) cancel();
  else return;
  requestAnimationFrame(() => {
    if (!document.activeElement || document.activeElement === document.body) focusTarget()?.focus();
  });
}
