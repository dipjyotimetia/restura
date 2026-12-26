import { LogEmpty } from '@/components/shared/messageLog/LogParts';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { McpNotificationEntry } from '@/features/mcp/lib/mcpNotifications';

interface McpNotificationsPanelProps {
  entries: McpNotificationEntry[];
  onClear: () => void;
}

/** Failures and severe log levels stand out; everything else is quiet. */
function kindColor(entry: McpNotificationEntry): string {
  if (entry.kind === 'error' || entry.kind === 'close') return 'var(--color-danger)';
  if (['error', 'critical', 'alert', 'emergency'].includes(entry.level ?? ''))
    return 'var(--color-danger)';
  return entry.level === 'warning' ? 'var(--color-warning)' : 'var(--sp-text-muted)';
}

/** How far a call is. Without a total there is only a number to show. */
function Progress({
  progress,
  label,
}: {
  progress: NonNullable<McpNotificationEntry['progress']>;
  label: string;
}) {
  const { value, total } = progress;
  const pct = total && total > 0 ? Math.min(100, Math.max(0, (value / total) * 100)) : undefined;
  return (
    <div className="mt-1 flex items-center gap-2 text-sp-11 text-sp-muted tabular-nums">
      {pct !== undefined && (
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={value}
          className="h-1.5 flex-1 overflow-hidden rounded-full bg-sp-hover"
        >
          <div className="h-full rounded-full bg-sp-accent" style={{ width: `${pct}%` }} />
        </div>
      )}
      <span className="shrink-0">{total !== undefined ? `${value}/${total}` : value}</span>
    </div>
  );
}

/**
 * Server→client MCP events for the live session (#858): progress for
 * in-flight calls, server log lines, list_changed, resources/updated, and
 * connection errors/closure. Newest first; the store bounds the buffer.
 */
export function McpNotificationsPanel({ entries, onClear }: McpNotificationsPanelProps) {
  if (entries.length === 0) return <LogEmpty>No events yet.</LogEmpty>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 justify-end px-2 pt-1">
        <Button size="sm" variant="ghost" onClick={onClear}>
          Clear events
        </Button>
      </div>
      <ScrollArea fitWidth className="min-h-0 flex-1">
        <ul className="space-y-1 p-2" aria-label="MCP server events">
          {entries.map((entry) => (
            <li key={entry.id} className="rounded-sp-btn bg-sp-surface-lo px-2.5 py-1.5">
              <div className="flex items-baseline gap-2 text-sp-11-5">
                {entry.kind === 'log' && entry.level && (
                  <span className="shrink-0 font-medium" style={{ color: kindColor(entry) }}>
                    {entry.level}
                  </span>
                )}
                <span
                  className="min-w-0 flex-1 text-sp-text break-words"
                  style={
                    entry.kind === 'error' || entry.kind === 'close'
                      ? { color: kindColor(entry) }
                      : undefined
                  }
                >
                  {entry.summary}
                </span>
                <span className="shrink-0 text-sp-11 text-sp-muted tabular-nums">
                  {new Date(entry.timestamp).toLocaleTimeString()}
                </span>
              </div>
              {entry.progress && <Progress progress={entry.progress} label={entry.summary} />}
              {entry.detail && (
                <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-sp-11 text-sp-muted">
                  {entry.detail}
                </pre>
              )}
            </li>
          ))}
        </ul>
      </ScrollArea>
    </div>
  );
}
