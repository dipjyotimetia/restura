import { Floater, Stat } from '@/components/ui/spatial';

export interface SseCountersProps {
  events: number;
  bytes: number;
  tokens: number;
  reconnects: number;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Right column bottom — 2x2 grid of stat tiles.
 */
export function SseCounters({ events, bytes, tokens, reconnects }: SseCountersProps) {
  return (
    <Floater radius="panel" elevation="float" className="flex flex-col overflow-hidden shrink-0">
      <div className="flex items-center justify-between px-3 h-10 border-b border-sp-line shrink-0">
        <span className="text-sp-13 font-medium text-sp-text">Counters</span>
      </div>
      <div className="grid grid-cols-2 gap-2 p-3">
        <div className="rounded-sp-card bg-sp-surface-lo px-3 py-2">
          <Stat label="Events" value={events.toLocaleString()} />
        </div>
        <div className="rounded-sp-card bg-sp-surface-lo px-3 py-2">
          <Stat label="Bytes" value={formatBytes(bytes)} />
        </div>
        <div className="rounded-sp-card bg-sp-surface-lo px-3 py-2">
          <Stat label="Tokens" value={tokens.toLocaleString()} />
        </div>
        <div className="rounded-sp-card bg-sp-surface-lo px-3 py-2">
          <Stat label="Reconnects" value={reconnects.toLocaleString()} />
        </div>
      </div>
    </Floater>
  );
}

export default SseCounters;
