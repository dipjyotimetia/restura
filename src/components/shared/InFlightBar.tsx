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
 * Elapsed time and Cancel for the request in flight on the visible tab. Its
 * own component so the 100ms tick doesn't re-render the response viewer.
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
    <div className="flex items-center gap-3 px-3 py-2 border-b border-sp-line text-sp-12">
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
      <button
        type="button"
        onClick={inFlight.cancel}
        className="ml-auto inline-flex h-7 items-center rounded-sp-btn border border-sp-line-strong bg-sp-surface px-2.5 text-sp-12 text-sp-text hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
      >
        Cancel
      </button>
    </div>
  );
}
