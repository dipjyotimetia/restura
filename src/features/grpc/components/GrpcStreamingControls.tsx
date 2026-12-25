'use client';

import { memo, useId, useMemo, useRef, useState } from 'react';
import { type LogRowProps, LogRows } from '@/components/shared/messageLog/LogRows';
import {
  MessageLogToolbar,
  useFrozenView,
} from '@/components/shared/messageLog/MessageLogControls';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  filteredEmptyText,
  filterLog,
  type LogDirection,
  type LogEntry,
} from '@/lib/shared/messageLog';
import { cn } from '@/lib/shared/utils';
import type { GrpcMethodType } from '@/types';
import type { BuilderStreamControl } from './runBuilderStream';

interface GrpcStreamingControlsProps {
  streamControl: BuilderStreamControl | null;
  methodType: GrpcMethodType;
  onCancel: () => void;
  /** Render the Cancel button. Off where the target bar's PrimaryAction already cancels. */
  showCancel?: boolean;
}

/** The box beside Invoke that sends into an open client or bidirectional stream. */
function StreamMessageBox({ control }: { control: BuilderStreamControl }) {
  const [text, setText] = useState(control.draft);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const noticeId = useId();
  const failed = notice?.failed === true;

  const handleSend = () => {
    try {
      const left = control.sendText(text);
      setNotice(
        left.length > 0
          ? { text: `Sent without ${left.join(', ')}: not in the schema`, failed: false }
          : null
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setNotice({ text: `Message not sent: ${detail}`, failed: true });
    }
  };

  return (
    <div className="flex items-center gap-1">
      <Textarea
        value={text}
        onChange={(e) => {
          control.draft = e.target.value;
          setText(e.target.value);
          setNotice(null);
        }}
        placeholder="{}"
        onKeyDown={(e) => {
          // Cmd/Ctrl+Enter sends this message instead of re-invoking.
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            handleSend();
          }
        }}
        className={cn(
          'h-7 w-[320px] min-w-[180px] resize-none font-mono text-xs py-1',
          failed && 'border-destructive'
        )}
        rows={1}
        aria-label="Stream message JSON"
        aria-invalid={failed ? true : undefined}
        aria-describedby={notice ? noticeId : undefined}
        title="JSON message to send (Cmd/Ctrl+Enter)"
      />
      <Button
        variant="outline"
        size="sm"
        onClick={handleSend}
        className="h-7 shrink-0 font-mono text-xs"
        title="Send message to stream"
      >
        Send
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => control.endStream()}
        className="h-7 shrink-0 font-mono text-xs"
        title="End client stream (sends EOF)"
      >
        End
      </Button>
      {notice && (
        <span
          id={noticeId}
          role={failed ? 'alert' : 'status'}
          className={cn(
            'text-sp-11 font-mono max-w-[320px] truncate',
            failed ? 'text-destructive' : 'text-warning'
          )}
          title={notice.text}
        >
          {notice.text}
        </span>
      )}
    </div>
  );
}

export default function GrpcStreamingControls({
  streamControl,
  methodType,
  onCancel,
  showCancel = true,
}: GrpcStreamingControlsProps) {
  if (!streamControl) return null;

  const canSendMessages =
    methodType === 'client-streaming' || methodType === 'bidirectional-streaming';

  return (
    <div className="flex items-center gap-2">
      {canSendMessages && <StreamMessageBox key={streamControl.id} control={streamControl} />}
      {showCancel && (
        <Button
          variant="destructive"
          size="sm"
          onClick={onCancel}
          className="h-7 shrink-0"
          aria-label="Cancel stream"
        >
          Cancel
        </Button>
      )}
    </div>
  );
}

const RECEIVED_ONLY: ReadonlyArray<LogDirection> = ['in'];

interface ReceivedMessage extends LogEntry {
  position: number;
}

const GrpcMessageRow = memo(function GrpcMessageRow({ item }: LogRowProps<ReceivedMessage>) {
  return (
    <div className="rounded-sp-btn bg-sp-surface-lo px-3 py-2">
      <div className="mb-1 text-sp-11 text-sp-muted">Message {item.position}</div>
      <pre className="whitespace-pre-wrap break-all font-mono text-sp-12 text-sp-text">
        {item.body}
      </pre>
    </div>
  );
});

export function GrpcStreamingMessages({
  messages,
  dropped = 0,
  positions,
  exportName = 'grpc-stream',
  exportMeta,
  onClear,
}: {
  messages: string[];
  /** Messages evicted or skipped (oversized) by the renderer's retention bound. */
  dropped?: number;
  /** Original 1-based stream position per message; defaults to a contiguous tail. */
  positions?: number[];
  exportName?: string;
  exportMeta?: Record<string, unknown>;
  onClear?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [direction, setDirection] = useState<LogDirection | 'all'>('all');
  const [frozen, setFrozen] = useState(false);
  // The log carries no receipt times; stamp each position when first seen so
  // the freeze cutoff (a wall-clock time) works. Reusing the entry also lets
  // unchanged rows skip rendering.
  const seen = useRef(new Map<number, ReceivedMessage>());
  const entries = useMemo(() => {
    // A new invocation restarts numbering at 1 — forget the old stamps.
    if (messages.length === 0) seen.current.clear();
    return messages.map((body, index) => {
      const position = positions?.[index] ?? dropped + index + 1;
      const known = seen.current.get(position);
      if (known?.body === body) return known;
      const entry: ReceivedMessage = {
        id: String(position),
        position,
        timestamp: known?.timestamp ?? Date.now(),
        direction: 'in',
        body,
      };
      seen.current.set(position, entry);
      return entry;
    });
  }, [messages, positions, dropped]);
  const filtered = useMemo(
    () => filterLog(entries, { query, direction }),
    [entries, query, direction]
  );
  const { visible, newCount } = useFrozenView(filtered, frozen);
  if (messages.length === 0 && dropped === 0) return null;

  return (
    <div className="space-y-2">
      <div className="text-sp-12 text-sp-muted">
        Streaming messages received: {messages.length + dropped}
      </div>
      <div className="-mx-3">
        <MessageLogToolbar
          query={query}
          onQueryChange={setQuery}
          direction={direction}
          onDirectionChange={setDirection}
          directions={RECEIVED_ONLY}
          frozen={frozen}
          newCount={newCount}
          onFrozenChange={setFrozen}
          exportEntries={() => filtered}
          exportName={exportName}
          {...(exportMeta ? { exportMeta } : {})}
          onClear={() => onClear?.()}
          hasEntries={!!onClear && messages.length > 0}
        />
      </div>
      {dropped > 0 && <StreamDroppedNotice dropped={dropped} />}
      <div className="space-y-2 max-h-96 overflow-y-auto">
        {messages.length > 0 && visible.length === 0 && (
          <div className="py-4 text-center text-sp-12 text-sp-muted">
            {filteredEmptyText('message', newCount)}
          </div>
        )}
        <LogRows items={visible} Row={GrpcMessageRow} rowHeight={80} className="space-y-2" />
      </div>
    </div>
  );
}

/** "N messages dropped" — shown when the retained window evicted or skipped messages. */
export function StreamDroppedNotice({ dropped }: { dropped: number }) {
  return (
    <div
      role="status"
      className="rounded-sp-btn bg-sp-surface-lo px-3 py-1.5 font-sans text-sp-11 text-sp-muted"
    >
      {dropped.toLocaleString()} {dropped === 1 ? 'message' : 'messages'} dropped — only the most
      recent are kept to bound memory.
    </div>
  );
}
