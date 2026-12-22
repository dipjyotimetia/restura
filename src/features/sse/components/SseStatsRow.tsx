import { StreamStats } from '@/components/shared/messageLog/LogParts';
import { Stat } from '@/components/ui/spatial';
import { ConnectionStatusBadge } from '@/components/ui/spatial/ConnectionBadge';

export interface SseStatsRowProps {
  status: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  events: number;
  bytes: number;
  tokens: number;
  lastEventId: string | undefined;
  avgGapMs: number | null;
  reconnects: number;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Stats strip below the URL bar: status (shared ConnectionStatusBadge) and
 * every counter of the stream, on one line. Stream/Stop control lives in the
 * URL bar only — no duplicate Stop here.
 */
export function SseStatsRow({
  status,
  events,
  bytes,
  tokens,
  lastEventId,
  avgGapMs,
  reconnects,
}: SseStatsRowProps) {
  return (
    <StreamStats>
      <ConnectionStatusBadge
        status={status === 'connected' ? 'streaming' : status}
        className="h-5 px-1.5"
      />

      <Stat inline label="Events" value={events.toLocaleString()} />
      <Stat inline label="Bytes" value={formatBytes(bytes)} />
      <Stat inline label="Tokens" value={tokens.toLocaleString()} />
      <Stat
        inline
        label="Last-Event-ID"
        value={lastEventId ? lastEventId : <span className="text-sp-dim">—</span>}
      />
      <Stat
        inline
        label="Avg gap"
        value={
          avgGapMs == null ? <span className="text-sp-dim">—</span> : `${avgGapMs.toFixed(0)}ms`
        }
      />
      <Stat inline label="Reconnect" value={reconnects.toString()} />
    </StreamStats>
  );
}

export default SseStatsRow;
