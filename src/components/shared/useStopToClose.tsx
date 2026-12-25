import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

/**
 * Closing a dialog that shows a run (Esc, ×, a click outside, Close) is refused
 * while the run goes on, with a way to stop it and close.
 */
export function useStopToClose(
  running: boolean,
  stop: () => void,
  close: () => void
): { requestClose: () => void; notice: ReactNode } {
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (!running) setRefused(false);
  }, [running]);

  return {
    requestClose: () => (running ? setRefused(true) : close()),
    notice: refused ? (
      <div
        role="status"
        className="flex items-center justify-between gap-3 rounded-sp-btn border border-warning/40 bg-warning/10 p-2"
      >
        <p className="text-sp-11 text-warning">Stop the run to close this dialog.</p>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => {
            stop();
            close();
          }}
        >
          Stop &amp; close
        </Button>
      </div>
    ) : null,
  };
}
