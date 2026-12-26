import { memo } from 'react';
import { DirectionTag, logRowClass } from '@/components/shared/messageLog/LogParts';
import type { LogRowProps } from '@/components/shared/messageLog/LogRows';
import { MessageAssertionBadge } from '@/components/shared/messageLog/MessageAssertionControls';
import type { StreamLogColumn } from '@/components/shared/messageLog/StreamLog';
import type { WebSocketMessage } from '@/features/websocket/store/useWebSocketStore';
import { formatBytes, formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';

const formatSize = (content: string): string => formatBytes(new Blob([content]).size);

const PREVIEW_CHARS = 240;
// Only this much of a payload is scanned for the one-line preview, so a 50 KB
// frame costs the same as a short one.
const PREVIEW_SCAN_CHARS = 4096;

export function previewContent(content: string): string {
  const head = content.length > PREVIEW_SCAN_CHARS ? content.slice(0, PREVIEW_SCAN_CHARS) : content;
  const collapsed = head.replace(/\s+/g, ' ').trim();
  return collapsed.length > PREVIEW_CHARS || head.length < content.length
    ? `${collapsed.slice(0, PREVIEW_CHARS)}…`
    : collapsed;
}

// Messages are immutable once logged, so the row's size label and preview are
// computed once per message instead of on every 100 ms flush re-render.
const rowSummaryCache = new WeakMap<object, { size: string; preview: string }>();

function rowSummary(msg: { content: string; dataType?: string }): {
  size: string;
  preview: string;
} {
  let summary = rowSummaryCache.get(msg);
  if (!summary) {
    summary = {
      size: msg.dataType === 'binary' ? 'Binary' : formatSize(msg.content),
      preview: previewContent(msg.content),
    };
    rowSummaryCache.set(msg, summary);
  }
  return summary;
}

/** Shared with the column header; a phone keeps only what fits a glance. */
export const MESSAGE_GRID = 'grid-cols-[72px_88px_64px_1fr] max-sm:grid-cols-[72px_1fr]';
export const MESSAGE_COLUMNS: readonly StreamLogColumn[] = [
  { label: 'Direction' },
  { label: 'Time', wideOnly: true },
  { label: 'Size', wideOnly: true },
  { label: 'Message' },
];

export const WebSocketMessageRow = memo(function WebSocketMessageRow({
  item: msg,
  selected,
  onSelect,
}: LogRowProps<WebSocketMessage>) {
  const summary = rowSummary(msg);
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onSelect(msg.id)}
        className={cn(logRowClass(selected), MESSAGE_GRID)}
      >
        <DirectionTag direction={msg.type} />
        <span className="text-sp-dim text-sp-11 tabular-nums max-sm:hidden">
          {formatClockTime(msg.timestamp)}
        </span>
        <span className="text-sp-dim text-sp-11 max-sm:hidden">{summary.size}</span>
        <span className="flex min-w-0 items-center text-sp-12 text-sp-text">
          <span className="truncate">{summary.preview}</span>
          <MessageAssertionBadge result={msg.assertion} />
        </span>
      </button>
    </li>
  );
});
