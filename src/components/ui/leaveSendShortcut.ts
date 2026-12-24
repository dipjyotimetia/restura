import type { KeyboardEvent } from 'react';
import { isKeyPress } from '@/lib/shared/ime';

/**
 * For the `onKeyDown` of a Radix trigger. Cmd/Ctrl+Enter sends the request, but
 * a focused trigger takes any Enter as "open": after picking an option the
 * shortcut reopened the menu. Radix skips its own handler when React's event
 * reads as default-prevented; only that flag is set, because the send listener
 * on `window` ignores a native event that really was prevented.
 */
export function leaveSendShortcut(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && isKeyPress(event, 'Enter')) {
    (event as { defaultPrevented: boolean }).defaultPrevented = true;
  }
}
