'use client';

import { X } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { LogLiveSummary } from '@/components/shared/messageLog/LogLiveSummary';
import {
  JumpToLatestPill,
  MessageLogToolbar,
} from '@/components/shared/messageLog/MessageLogControls';
import type { HttpStreamEvent } from '@/features/http/lib/streamingResponseReader';
import { formatBytes, formatClockTime } from '@/lib/shared/console-format';
import {
  filteredEmptyText,
  filterLog,
  type LogDirection,
  type LogEntry,
} from '@/lib/shared/messageLog';
import { cn } from '@/lib/shared/utils';
import { WindowedList, type WindowedListHandle } from './lib/windowedList';

export interface StreamingResponseViewerProps {
  events: AsyncIterable<HttpStreamEvent>;
  /** Maximum events kept in the rendered window. Older events are dropped. Default 5000. */
  maxRetained?: number;
  /** The user stopped this stream: its end reads "Stopped", not "Ended". */
  stopped?: boolean;
}

/** One line per row: multi-line chunks are clamped here and shown whole in the detail pane. */
const ITEM_HEIGHT = 28;
const DIRECTIONS: ReadonlyArray<LogDirection> = ['in', 'system'];

type StreamStatus = 'streaming' | 'closed' | 'error';
type ShownStatus = StreamStatus | 'stopped';

/** A received event as the log shows it: when it arrived and how big it was. */
interface StreamRow extends LogEntry {
  event: HttpStreamEvent;
  bytes: number;
}

const encoder = new TextEncoder();

function toRow(event: HttpStreamEvent, id: number, timestamp: number): StreamRow {
  const base = { id: String(id), timestamp, event };
  switch (event.type) {
    case 'sse': {
      const body = event.payload.data;
      return {
        ...base,
        direction: 'in',
        label: event.payload.event ?? 'message',
        body,
        bytes: encoder.encode(body).byteLength,
      };
    }
    case 'ndjson': {
      const body = JSON.stringify(event.payload);
      return {
        ...base,
        direction: 'in',
        label: 'json',
        body,
        bytes: encoder.encode(body).byteLength,
      };
    }
    case 'raw':
      return {
        ...base,
        direction: 'in',
        label: 'chunk',
        body: event.payload,
        bytes: encoder.encode(event.payload).byteLength,
      };
    case 'end':
      return {
        ...base,
        direction: 'system',
        label: 'end',
        body: `Stream ended (${formatBytes(event.bytesRead)} in ${event.durationMs}ms)`,
        bytes: 0,
      };
    case 'error':
      return { ...base, direction: 'error', label: 'error', body: event.error, bytes: 0 };
  }
}

const STATUS_LABEL: Record<ShownStatus, string> = {
  streaming: 'Streaming',
  closed: 'Ended',
  stopped: 'Stopped',
  error: 'Error',
};

export function StreamingResponseViewer(props: StreamingResponseViewerProps) {
  const { events, maxRetained = 5000, stopped = false } = props;

  const [rendered, setRendered] = useState<StreamRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [status, setStatus] = useState<StreamStatus>('streaming');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [query, setQuery] = useState('');
  const [direction, setDirection] = useState<LogDirection | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const bufferedRef = useRef<StreamRow[]>([]);
  const nextIdRef = useRef(0);
  const listRef = useRef<WindowedListHandle>(null);
  const [showJumpPill, setShowJumpPill] = useState(false);
  const [bufferedCount, setBufferedCount] = useState(0);

  // Called only from the stream-reading effect below: reads the latest
  // `paused` / `maxRetained` without restarting the stream when they change.
  const append = useEffectEvent((event: HttpStreamEvent) => {
    const row = toRow(event, nextIdRef.current++, Date.now());
    // While paused everything is held back, the end marker included, so it
    // lands after the data that arrived before it on resume.
    if (paused) {
      const buffered = bufferedRef.current;
      buffered.push(row);
      // Bound the paused buffer like the rendered window: older events would be
      // dropped on resume anyway.
      if (buffered.length > maxRetained) {
        buffered.splice(0, buffered.length - maxRetained);
      }
      setBufferedCount(buffered.length);
      return;
    }
    setRendered((prev) => {
      const next = prev.concat(row);
      return next.length > maxRetained ? next.slice(next.length - maxRetained) : next;
    });
  });

  // A new `events` iterable is a new stream (new request, or another tab's
  // response): start from a clean slate instead of showing the old rows,
  // counters, status and error under it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `events` identity is the trigger
  useEffect(() => {
    bufferedRef.current = [];
    setRendered([]);
    setTotalCount(0);
    setTotalBytes(0);
    setStatus('streaming');
    setErrorMessage(null);
    setPaused(false);
    setBufferedCount(0);
    setShowJumpPill(false);
    setSelectedId(null);
  }, [events]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        for await (const event of events) {
          if (cancelled) break;
          if (event.type === 'sse' || event.type === 'ndjson' || event.type === 'raw') {
            setTotalCount((c) => c + 1);
          }
          if (event.type === 'end') {
            setStatus('closed');
            setTotalBytes(event.bytesRead);
            append(event);
          } else if (event.type === 'error') {
            setStatus('error');
            setErrorMessage(event.error);
            setTotalBytes(event.bytesRead);
            // do not append error rows inline — the dedicated footer renders the message
          } else {
            append(event);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setStatus('error');
          setErrorMessage(err instanceof Error ? err.message : 'Stream failed');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [events]);

  const visible = useMemo(
    () => filterLog(rendered, { query, direction }),
    [rendered, query, direction]
  );
  const selected = useMemo(
    () => (selectedId === null ? null : (rendered.find((r) => r.id === selectedId) ?? null)),
    [rendered, selectedId]
  );

  // Auto-scroll when new events arrive, unless user has scrolled up. Compares
  // the last row, not the count: a full log keeps a constant length, and a
  // filtered-out event adds no row.
  const lastRowIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const lastRowId = visible.at(-1)?.id;
    const hasNewRow = lastRowId !== lastRowIdRef.current;
    lastRowIdRef.current = lastRowId;
    if (visible.length === 0 || (listRef.current?.isAtBottom() ?? true)) {
      requestAnimationFrame(() => listRef.current?.scrollToBottom());
      setShowJumpPill(false);
    } else if (hasNewRow) {
      setShowJumpPill(true);
    }
  }, [visible]);

  const onScroll = useCallback(() => {
    if (listRef.current?.isAtBottom()) setShowJumpPill(false);
  }, []);

  const setFrozen = useCallback(
    (frozen: boolean) => {
      if (!frozen) {
        // Resume — drain buffered events
        const drained = bufferedRef.current;
        bufferedRef.current = [];
        setBufferedCount(0);
        setRendered((prev) => {
          const merged = prev.concat(drained);
          return merged.length > maxRetained ? merged.slice(merged.length - maxRetained) : merged;
        });
        setPaused(false);
      } else {
        setPaused(true);
      }
    },
    [maxRetained]
  );

  const jumpToLatest = useCallback(() => {
    listRef.current?.scrollToBottom();
    setShowJumpPill(false);
  }, []);

  const clear = useCallback(() => {
    bufferedRef.current = [];
    setBufferedCount(0);
    setRendered([]);
    setSelectedId(null);
  }, []);

  const shown: ShownStatus = stopped && status !== 'error' ? 'stopped' : status;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 border-b border-sp-line px-3 py-2 text-sm">
        <span
          role="status"
          className={cn(
            'flex items-center gap-1.5',
            shown === 'streaming' && 'text-success',
            shown === 'error' && 'text-danger',
            shown === 'stopped' && 'text-warning',
            shown === 'closed' && 'text-sp-muted'
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'inline-block size-2 rounded-full',
              shown === 'streaming' && 'bg-success animate-pulse',
              shown === 'error' && 'bg-danger',
              shown === 'stopped' && 'bg-warning',
              shown === 'closed' && 'bg-sp-muted'
            )}
          />
          {STATUS_LABEL[shown]}
        </span>
        <span className="text-sp-muted tabular-nums">
          {totalCount.toLocaleString()} {totalCount === 1 ? 'event' : 'events'}
        </span>
        <span className="text-sp-muted tabular-nums">{formatBytes(totalBytes)}</span>
      </div>

      <MessageLogToolbar
        query={query}
        onQueryChange={setQuery}
        direction={direction}
        onDirectionChange={setDirection}
        directions={DIRECTIONS}
        frozen={paused}
        newCount={bufferedCount}
        onFrozenChange={setFrozen}
        exportEntries={() => visible.map(({ event: _event, bytes: _bytes, ...entry }) => entry)}
        exportName="http-stream"
        exportMeta={{ protocol: 'http-stream' }}
        onClear={clear}
        hasEntries={rendered.length > 0}
      />

      <LogLiveSummary count={totalCount} noun="event" />
      <div
        className="flex-1 min-h-0 relative"
        role="log"
        aria-live="off"
        aria-label="Stream events"
      >
        {rendered.length > 0 && visible.length === 0 ? (
          <p className="px-3 py-2 text-sp-12 italic text-sp-muted">
            {filteredEmptyText('event', bufferedCount)}
          </p>
        ) : (
          <WindowedList<StreamRow>
            ref={listRef}
            items={visible}
            itemHeight={ITEM_HEIGHT}
            onScroll={onScroll}
            renderItem={(row) => (
              <HttpStreamEventRow
                key={row.id}
                row={row}
                selected={row.id === selectedId}
                onSelect={() => setSelectedId(row.id === selectedId ? null : row.id)}
              />
            )}
          />
        )}
        <JumpToLatestPill visible={showJumpPill} onClick={jumpToLatest} />
      </div>

      {selected && <StreamEventDetail row={selected} onClose={() => setSelectedId(null)} />}

      {errorMessage && (
        <div
          role="alert"
          className="border-t border-sp-line px-3 py-2 text-sm text-danger"
          style={{ background: 'color-mix(in oklch, var(--color-danger) 10%, transparent)' }}
        >
          {errorMessage}
        </div>
      )}
    </div>
  );
}

function HttpStreamEventRow({
  row,
  selected,
  onSelect,
}: {
  row: StreamRow;
  selected: boolean;
  onSelect: () => void;
}) {
  if (row.event.type === 'end') {
    return (
      <div className="flex h-full items-center gap-2 border-b border-sp-line px-3 text-xs italic text-sp-muted">
        <span className="font-mono tabular-nums not-italic text-sp-dim">
          {formatClockTime(row.timestamp)}
        </span>
        <span className="truncate">▾ {row.body}</span>
      </div>
    );
  }
  const sseId = row.event.type === 'sse' ? row.event.payload.id : undefined;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      title="Show the full event"
      className={cn(
        'flex h-full w-full items-center gap-2 border-b border-sp-line px-3 text-left font-mono text-xs hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent',
        selected && 'bg-sp-hover'
      )}
    >
      <span className="shrink-0 tabular-nums text-sp-dim">{formatClockTime(row.timestamp)}</span>
      <span className="shrink-0 text-sp-muted">{row.label}</span>
      {sseId && <span className="shrink-0 text-sp-dim">#{sseId}</span>}
      <span className="min-w-0 flex-1 truncate whitespace-nowrap text-sp-text">{row.body}</span>
      <span className="shrink-0 tabular-nums text-sp-dim">{formatBytes(row.bytes)}</span>
    </button>
  );
}

/** The whole selected event: pretty-printed JSON when it parses, else the text as sent. */
function StreamEventDetail({ row, onClose }: { row: StreamRow; onClose: () => void }) {
  const pretty = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(row.body), null, 2);
    } catch {
      return row.body;
    }
  }, [row.body]);
  return (
    <section
      aria-label="Event detail"
      className="flex max-h-[40%] min-h-24 shrink-0 flex-col border-t border-sp-line"
    >
      <div className="flex items-center gap-2 border-b border-sp-line px-3 py-1 text-sp-11 text-sp-muted">
        <span className="font-mono tabular-nums">{formatClockTime(row.timestamp)}</span>
        <span>{row.label}</span>
        <span className="tabular-nums">{formatBytes(row.bytes)}</span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close event detail"
          className="inline-flex size-6 items-center justify-center rounded-sp-chip hover:bg-sp-hover hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <pre className="flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs text-sp-text">
        {pretty}
      </pre>
    </section>
  );
}
