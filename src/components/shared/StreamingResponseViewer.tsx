'use client';

import { Pause, Play } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { JumpToLatestPill } from '@/components/shared/messageLog/MessageLogControls';
import { Button } from '@/components/ui/button';
import type { HttpStreamEvent } from '@/features/http/lib/streamingResponseReader';
import { WindowedList, type WindowedListHandle } from './lib/windowedList';

export interface StreamingResponseViewerProps {
  events: AsyncIterable<HttpStreamEvent>;
  /** Maximum events kept in the rendered window. Older events are dropped. Default 5000. */
  maxRetained?: number;
}

const ITEM_HEIGHT = 36;
const VIEWPORT_HEIGHT = 480;

export function StreamingResponseViewer(props: StreamingResponseViewerProps) {
  const { events, maxRetained = 5000 } = props;

  const [rendered, setRendered] = useState<HttpStreamEvent[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [status, setStatus] = useState<'streaming' | 'closed' | 'error'>('streaming');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);

  const bufferedRef = useRef<HttpStreamEvent[]>([]);
  const pausedRef = useRef(false);
  const listRef = useRef<WindowedListHandle>(null);
  const [showJumpPill, setShowJumpPill] = useState(false);
  const [bufferedCount, setBufferedCount] = useState(0);

  pausedRef.current = paused;
  const maxRetainedRef = useRef(maxRetained);
  maxRetainedRef.current = maxRetained;

  const append = useCallback((event: HttpStreamEvent) => {
    // While paused everything is held back, the end marker included, so it
    // lands after the data that arrived before it on resume.
    if (pausedRef.current) {
      const buffered = bufferedRef.current;
      buffered.push(event);
      // Bound the paused buffer like the rendered window: older events would be
      // dropped on resume anyway.
      if (buffered.length > maxRetainedRef.current) {
        buffered.splice(0, buffered.length - maxRetainedRef.current);
      }
      setBufferedCount(buffered.length);
      return;
    }
    setRendered((prev) => {
      const next = prev.concat(event);
      const max = maxRetainedRef.current;
      return next.length > max ? next.slice(next.length - max) : next;
    });
  }, []);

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
  }, [events, append]);

  // Auto-scroll when new events arrive, unless user has scrolled up
  useEffect(() => {
    if (listRef.current?.isAtBottom() ?? true) {
      requestAnimationFrame(() => listRef.current?.scrollToBottom());
      setShowJumpPill(false);
    } else {
      setShowJumpPill(true);
    }
  }, [rendered.length]);

  const onScroll = useCallback(() => {
    if (listRef.current?.isAtBottom()) setShowJumpPill(false);
  }, []);

  const togglePause = useCallback(() => {
    if (paused) {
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
  }, [paused, maxRetained]);

  const jumpToLatest = useCallback(() => {
    listRef.current?.scrollToBottom();
    setShowJumpPill(false);
  }, []);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 border-b border-sp-line px-3 py-2 text-sm">
        <span
          className={[
            'flex items-center gap-1.5',
            status === 'streaming'
              ? 'text-[var(--color-success)]'
              : status === 'error'
                ? 'text-[var(--color-danger)]'
                : 'text-sp-muted',
          ].join(' ')}
        >
          <span
            className={[
              'inline-block size-2 rounded-full',
              status === 'streaming'
                ? 'bg-[var(--color-success)] animate-pulse'
                : status === 'error'
                  ? 'bg-[var(--color-danger)]'
                  : 'bg-muted-foreground',
            ].join(' ')}
          />
          {status === 'streaming' ? 'Streaming' : status === 'error' ? 'Error' : 'Ended'}
        </span>
        <span className="text-sp-muted">{totalCount} events</span>
        <span className="text-sp-muted">{totalBytes} bytes</span>
        <div className="flex-1" />
        {(status === 'streaming' || bufferedCount > 0) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={togglePause}
            aria-label={paused ? 'Resume' : 'Pause'}
          >
            {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
            <span className="ml-1">{paused ? 'Resume' : 'Pause'}</span>
          </Button>
        )}
      </div>

      <div className="flex-1 relative">
        <WindowedList<HttpStreamEvent>
          ref={listRef}
          items={rendered}
          itemHeight={ITEM_HEIGHT}
          height={VIEWPORT_HEIGHT}
          onScroll={onScroll}
          renderItem={(event, index) => <HttpStreamEventRow key={index} event={event} />}
        />
        <JumpToLatestPill visible={showJumpPill} onClick={jumpToLatest} />
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="border-t border-sp-line px-3 py-2 text-sm text-[var(--color-danger)]"
          style={{ background: 'color-mix(in oklch, var(--color-danger) 10%, transparent)' }}
        >
          {errorMessage}
        </div>
      )}
    </div>
  );
}

function HttpStreamEventRow({ event }: { event: HttpStreamEvent }) {
  if (event.type === 'sse') {
    const e = event.payload;
    return (
      <div className="flex items-baseline gap-2 px-3 py-1.5 text-sm border-b border-sp-line">
        <span className="text-xs font-mono opacity-60">{e.event ?? 'message'}</span>
        {e.id && <span className="text-xs font-mono opacity-40">#{e.id}</span>}
        <span className="truncate font-mono text-xs">{e.data}</span>
      </div>
    );
  }
  if (event.type === 'ndjson') {
    return (
      <div className="px-3 py-1.5 text-sm border-b border-sp-line font-mono text-xs truncate">
        {JSON.stringify(event.payload)}
      </div>
    );
  }
  if (event.type === 'raw') {
    return (
      <div className="px-3 py-1.5 text-sm border-b border-sp-line font-mono text-xs whitespace-pre-wrap">
        {event.payload}
      </div>
    );
  }
  if (event.type === 'end') {
    return (
      <div className="px-3 py-2 text-xs text-sp-muted italic border-b border-sp-line">
        ▾ Stream ended ({event.bytesRead} B in {event.durationMs}ms)
      </div>
    );
  }
  // error type — also rendered in the error footer; but show inline for context
  return (
    <div className="px-3 py-2 text-xs text-[var(--color-danger)] border-b border-sp-line">
      Error: {event.error}
    </div>
  );
}
