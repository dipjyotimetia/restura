import { Stat } from '@/components/ui/spatial';
import { ConnectionStatusBadge } from '@/components/ui/spatial/ConnectionBadge';

export interface SseStatsRowProps {
  status: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  events: number;
  lastEventId: string | undefined;
  avgGapMs: number | null;
  reconnects: number;
}

/**
 * Stats strip below the URL bar: status (shared ConnectionStatusBadge) |
 * Events | Last-Event-ID | Avg gap | Reconnect. Stream/Stop control lives in the
 * URL bar only — no duplicate Stop here.
 */
export function SseStatsRow({
  status,
  events,
  lastEventId,
  avgGapMs,
  reconnects,
}: SseStatsRowProps) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 px-4 py-2.5 border-b border-sp-line bg-sp-surface-lo/40">
      <div className="flex flex-col gap-0.5">
        <span className="sp-label">Status</span>
        <ConnectionStatusBadge
          status={status === 'connected' ? 'streaming' : status}
          className="h-6 px-2"
        />
      </div>

      <Stat label="Events" value={events.toLocaleString()} />
      <Stat
        label="Last-Event-ID"
        value={lastEventId ? lastEventId : <span className="text-sp-dim">—</span>}
      />
      <Stat
        label="Avg gap"
        value={
          avgGapMs == null ? <span className="text-sp-dim">—</span> : `${avgGapMs.toFixed(0)}ms`
        }
      />
      <Stat label="Reconnect" value={reconnects.toString()} />
    </div>
  );
}

export default SseStatsRow;
