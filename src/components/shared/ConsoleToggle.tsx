import { SquareTerminal } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { ChromeIconButton } from '@/components/shared/ChromeControls';
import {
  toggleConsole,
  useConsoleOpen,
} from '@/features/http/components/NetworkConsole/consoleTab';
import { httpLikeStatus } from '@/lib/shared/console-format';
import { type ConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';

/** 4xx, 5xx and requests that got no response (status 0). */
function countFailed(entries: readonly ConsoleEntry[]): number {
  let failed = 0;
  for (const entry of entries) {
    const status = httpLikeStatus(entry.protocol, entry.response.status);
    if (status < 200 || status >= 400) failed += 1;
  }
  return failed;
}

/**
 * Opens and closes the console pane (`ConsoleDrawer`). It speaks up only for an
 * exception: requests failed, or capture is paused and traffic is being dropped.
 */
export function ConsoleToggle() {
  const open = useConsoleOpen();
  const { failed, paused } = useConsoleStore(
    useShallow((s) => ({
      failed: countFailed(s.entries),
      paused: !s.captureEnabled,
    }))
  );
  const name = [
    'Console',
    failed > 0 ? `${failed} failed ${failed === 1 ? 'request' : 'requests'}` : '',
    paused ? 'paused' : '',
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <ChromeIconButton
      label={open ? 'Hide console' : 'Show console'}
      name={name}
      shortcutId="toggle-console"
      onClick={toggleConsole}
      aria-expanded={open}
      aria-controls={open ? 'console-drawer-body' : undefined}
      className="aria-expanded:bg-sp-hover aria-expanded:text-sp-text px-1.5"
    >
      <SquareTerminal aria-hidden="true" />
      {failed > 0 && <span className="tabular-nums text-danger">{failed} failed</span>}
      {paused && <span className="text-warning">Paused</span>}
    </ChromeIconButton>
  );
}
