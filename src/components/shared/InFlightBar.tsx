import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DownloadProgress } from '@/lib/shared/transport';
import { formatBytes, formatTime } from '@/lib/shared/utils';
import { useActiveTabId } from '@/store/selectors';
import { useUiStore } from '@/store/useUiStore';

/** `Saving to a file: 12 MB of 80 MB`, with a bar when the total is known. */
function DownloadStatus({ progress }: { progress: DownloadProgress }) {
  if (progress.phase === 'choosing') return <>Choose where to save the response…</>;
  const { received, total } = progress;
  return (
    <>
      Saving to a file…{' '}
      <span className="font-mono tabular-nums text-sp-text">
        {formatBytes(received)}
        {total ? ` of ${formatBytes(total)}` : ''}
      </span>
      {total ? (
        <progress
          aria-label="Download progress"
          className="mx-1 inline-block h-1.5 w-32 appearance-none overflow-hidden rounded-full align-middle [&::-webkit-progress-bar]:bg-sp-line-strong [&::-webkit-progress-value]:bg-sp-accent"
          value={received}
          max={total}
        />
      ) : null}
    </>
  );
}

/**
 * Elapsed time of the request in flight on the visible tab. Its own component so
 * the 100ms tick doesn't re-render the response viewer. Cancel is the target
 * bar's main button, which stays above the panes at every width.
 */
export function InFlightBar() {
  const activeTabId = useActiveTabId();
  const inFlight = useUiStore((s) => (activeTabId ? s.inFlightByTab[activeTabId] : undefined));
  const [now, setNow] = useState(() => Date.now());
  const visible = inFlight !== undefined;

  useEffect(() => {
    if (!visible) return;
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [visible]);

  if (!visible || !inFlight) return null;
  return (
    <div className="flex min-h-9 items-center gap-3 px-3 py-1 text-sp-12">
      <Loader2 className="h-3.5 w-3.5 animate-spin text-sp-accent" aria-hidden="true" />
      <span className="text-sp-muted">
        {inFlight.download ? (
          <DownloadStatus progress={inFlight.download} />
        ) : (
          'Waiting for response…'
        )}{' '}
        <span className="font-mono tabular-nums text-sp-text">
          {formatTime(Math.max(0, now - inFlight.startedAt))}
        </span>
      </span>
    </div>
  );
}
