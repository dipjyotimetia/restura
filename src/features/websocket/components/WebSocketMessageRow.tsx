import { memo } from 'react';
import type { LogRowProps } from '@/components/shared/messageLog/LogRows';
import { MessageAssertionBadge } from '@/components/shared/messageLog/MessageAssertionControls';
import type {
  WebSocketMessage,
  WebSocketMessageType,
} from '@/features/websocket/store/useWebSocketStore';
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
      size: msg.dataType === 'binary' ? 'bin' : formatSize(msg.content),
      preview: previewContent(msg.content),
    };
    rowSummaryCache.set(msg, summary);
  }
  return summary;
}

function DirTag({ type }: { type: WebSocketMessageType }) {
  if (type === 'sent') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
        style={{
          color: 'var(--color-proto-ws)',
          background: 'color-mix(in srgb, var(--color-proto-ws) 16%, transparent)',
        }}
      >
        → tx
      </span>
    );
  }
  if (type === 'received') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
        style={{
          color: 'var(--color-success)',
          background: 'color-mix(in srgb, var(--color-success) 16%, transparent)',
        }}
      >
        ← rx
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
      style={{
        color: 'var(--color-warning)',
        background: 'color-mix(in srgb, var(--color-warning) 16%, transparent)',
      }}
    >
      sys
    </span>
  );
}

/** Shared with the column header; a phone keeps only what fits a glance. */
export const MESSAGE_GRID = 'grid-cols-[52px_88px_64px_1fr] max-sm:grid-cols-[52px_1fr]';

export const WebSocketMessageRow = memo(function WebSocketMessageRow({
  item: msg,
  selected,
  onSelect,
}: LogRowProps<WebSocketMessage>) {
  const summary = rowSummary(msg);
  return (
    <button
      type="button"
      onClick={() => onSelect(msg.id)}
      className={cn(
        'grid w-full items-center gap-3 px-3 py-1.5 text-left border-l-2 transition-colors sp-stream-row',
        MESSAGE_GRID,
        selected ? 'bg-sp-active border-sp-accent' : 'border-transparent hover:bg-sp-hover'
      )}
    >
      <DirTag type={msg.type} />
      <span className="text-sp-dim text-sp-11 tabular-nums max-sm:hidden">
        {formatClockTime(msg.timestamp)}
      </span>
      <span className="text-sp-dim text-sp-11 max-sm:hidden">{summary.size}</span>
      <span className="flex min-w-0 items-center text-sp-12 text-sp-text">
        <span className="truncate">{summary.preview}</span>
        <MessageAssertionBadge result={msg.assertion} />
      </span>
    </button>
  );
});
