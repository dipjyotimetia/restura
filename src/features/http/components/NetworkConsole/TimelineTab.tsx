'use client';

import {
  Anchor,
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  Download,
  Info,
  Search,
  Waypoints,
} from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { JumpToLatestPill } from '@/components/shared/messageLog/MessageLogControls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ProtoChip, protocolLabel, Segmented } from '@/components/ui/spatial';
import { useStickToBottom } from '@/hooks/useStickToBottom';
import { downloadExportFile } from '@/lib/shared/console-export';
import { formatBytes, formatClockTime } from '@/lib/shared/console-format';
import {
  buildTimelineJsonl,
  compileTimelineSearch,
  filterTimeline,
  formatDelta,
  type StreamDirection,
  type StreamEvent,
  type StreamProtocol,
  type TimelineSearchMode,
} from '@/lib/shared/stream-timeline';
import { cn } from '@/lib/shared/utils';
import { useStreamTimelineStore } from '@/store/useStreamTimelineStore';
import { filterChip } from './filterChip';
import { useTimelineRegexMatches } from './useTimelineRegexMatches';

const SEARCH_MODES: Array<{ value: TimelineSearchMode; label: string; placeholder: string }> = [
  { value: 'text', label: 'Text', placeholder: 'Search payload, label, connection…' },
  { value: 'regex', label: 'Regex', placeholder: 'e.g. "orderId":\\s*\\d+' },
  { value: 'jsonpath', label: 'JSONPath', placeholder: 'e.g. $.type or $.items[?(@.id > 10)]' },
];

/** Rendering every row of a 5k-event buffer janks; show the newest slice. */
const MAX_RENDERED_ROWS = 500;

function DirectionIcon({ direction }: { direction: StreamDirection }) {
  if (direction === 'in') return <ArrowDownLeft className="h-3.5 w-3.5 text-success" />;
  if (direction === 'out') return <ArrowUpRight className="h-3.5 w-3.5 text-info" />;
  return <Info className="h-3.5 w-3.5 text-muted-foreground" />;
}

export default function TimelineTab() {
  const { events, totalBytes, evicted, flush } = useStreamTimelineStore(
    useShallow((s) => ({
      events: s.events,
      totalBytes: s.totalBytes,
      evicted: s.evicted,
      flush: s.flush,
    }))
  );
  const [mode, setMode] = useState<TimelineSearchMode>('text');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [protocols, setProtocols] = useState<ReadonlySet<StreamProtocol> | null>(null);
  const [connectionFilter, setConnectionId] = useState<string>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [anchorId, setAnchorId] = useState<string | null>(null);

  // Text and JSONPath match synchronously; regex runs in a time-boxed worker.
  const syncSearch = useMemo(
    () =>
      compileTimelineSearch(
        mode === 'regex' ? 'text' : mode,
        mode === 'regex' ? '' : deferredQuery
      ),
    [mode, deferredQuery]
  );
  const regex = useTimelineRegexMatches(events, deferredQuery, mode === 'regex');
  const search =
    mode !== 'regex'
      ? syncSearch
      : regex.error
        ? ({ ok: false, error: regex.error } as const)
        : ({ ok: true, match: regex.match } as const);

  const connections = useMemo(() => {
    const map = new Map<string, StreamProtocol>();
    for (const e of events) if (!map.has(e.connectionId)) map.set(e.connectionId, e.protocol);
    return [...map.entries()];
  }, [events]);

  // A connection whose events were cleared or evicted is no longer in the menu;
  // its filter must not keep hiding everything else.
  const connectionId = connections.some(([id]) => id === connectionFilter)
    ? connectionFilter
    : 'all';

  // Chips for protocols with events, plus active filters so they can be undone.
  const chips = useMemo(
    () => [...new Set([...connections.map(([, protocol]) => protocol), ...(protocols ?? [])])],
    [connections, protocols]
  );

  const filtered = useMemo(
    () =>
      search.ok ? filterTimeline(events, { protocols, connectionId, match: search.match }) : [],
    [events, protocols, connectionId, search]
  );
  const rendered =
    filtered.length > MAX_RENDERED_ROWS ? filtered.slice(-MAX_RENDERED_ROWS) : filtered;

  const follow = useStickToBottom(rendered.at(-1)?.seq ?? 0);

  const anchor = anchorId ? events.find((e) => e.id === anchorId) : undefined;
  const selected = selectedId ? events.find((e) => e.id === selectedId) : undefined;

  const toggleProtocol = (p: StreamProtocol) => {
    setProtocols((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      const everyone = chips.length > 1 && next.size === chips.length;
      return next.size === 0 || everyone ? null : next;
    });
  };

  const handleExport = () => {
    flush();
    // The button is disabled while nothing matches, so `filtered` is non-empty.
    const list = filtered;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    downloadExportFile({
      filename: `restura-timeline-${stamp}.jsonl`,
      mimeType: 'application/x-ndjson',
      contents: buildTimelineJsonl(list),
      excludedEntries: 0,
    });
    toast.success(`Exported ${list.length} timeline events`);
  };

  const clearFilters = () => {
    setQuery('');
    setProtocols(null);
    setConnectionId('all');
  };

  const handleCopy = async (event: StreamEvent) => {
    try {
      await navigator.clipboard.writeText(event.payload);
      toast.success('Payload copied');
    } catch {
      toast.error('Failed to copy');
    }
  };

  const renderRow = (event: StreamEvent, index: number) => {
    const previous = index > 0 ? rendered[index - 1] : undefined;
    const delta = anchor ? event.ts - anchor.ts : previous ? event.ts - previous.ts : 0;
    const isSelected = event.id === selectedId;
    const isAnchor = event.id === anchorId;
    const preview = event.payload.length > 120 ? `${event.payload.slice(0, 120)}…` : event.payload;
    return (
      <button
        key={event.id}
        type="button"
        data-testid="timeline-row"
        onClick={() => setSelectedId(event.id)}
        aria-pressed={isSelected}
        aria-label={`${event.direction} ${event.protocol} event${event.label ? `: ${event.label}` : ''}`}
        className={cn(
          'flex w-full items-center gap-2 px-3 py-1 text-left border-b border-border/50 hover:bg-sp-hover text-sp-11',
          isSelected && 'bg-sp-active hover:bg-sp-active',
          event.direction === 'system' && !isSelected && 'bg-sp-surface-lo',
          isAnchor && !isSelected && 'bg-sp-surface-hi'
        )}
      >
        <span className="font-mono tabular-nums text-muted-foreground w-[84px] shrink-0">
          {formatClockTime(event.ts)}
        </span>
        <span
          className="font-mono tabular-nums text-sp-muted w-[64px] shrink-0 text-right"
          title={anchor ? 'Time since anchor' : 'Time since previous event'}
        >
          {isAnchor ? 'anchor' : formatDelta(delta)}
        </span>
        <DirectionIcon direction={event.direction} />
        <ProtoChip protocol={event.protocol} className="shrink-0" />
        {event.label && (
          <span className="font-mono text-sp-muted truncate max-w-[140px] shrink-0">
            {event.label}
          </span>
        )}
        <span className={cn('font-mono truncate min-w-0', event.kind === 'error' && 'text-danger')}>
          {preview || <span className="text-muted-foreground">(empty)</span>}
        </span>
      </button>
    );
  };

  return (
    <div className="flex h-full max-sm:flex-col">
      <div className="flex-1 min-w-0 min-h-0 flex flex-col border-r border-sp-line max-sm:border-r-0 max-sm:border-b">
        <div className="p-2 border-b border-border space-y-1.5">
          <div className="flex items-center gap-2 max-sm:flex-wrap">
            <Segmented
              size="sm"
              ariaLabel="Search mode"
              options={SEARCH_MODES}
              value={mode}
              onChange={setMode}
            />
            <div className="relative flex-1 min-w-0 max-sm:order-last max-sm:basis-full">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={SEARCH_MODES.find((m) => m.value === mode)?.placeholder}
                aria-label="Search timeline"
                aria-invalid={!search.ok}
                className={cn('h-7 pl-7 text-xs', !search.ok && 'border-danger/60')}
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-sp-11"
              onClick={handleExport}
              disabled={filtered.length === 0}
            >
              <Download className="h-3 w-3" />
              JSONL
            </Button>
          </div>
          {regex.pending && (
            <p className="text-sp-11 text-sp-muted" aria-live="polite">
              Searching…
            </p>
          )}
          {!search.ok && (
            <p role="alert" className="text-sp-11 text-danger">
              {search.error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              aria-pressed={!protocols}
              onClick={() => setProtocols(null)}
              className={filterChip(!protocols)}
            >
              All
            </button>
            {chips.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={protocols?.has(p) ?? false}
                onClick={() => toggleProtocol(p)}
                className={filterChip(protocols?.has(p) ?? false)}
              >
                {protocolLabel(p)}
              </button>
            ))}
            <select
              value={connectionId}
              onChange={(e) => setConnectionId(e.target.value)}
              aria-label="Filter by connection"
              className="ml-2 h-6 max-w-[220px] rounded-sp-chip border border-sp-line bg-sp-surface-lo px-1 text-sp-11 font-mono text-muted-foreground"
            >
              <option value="all">All connections</option>
              {connections.map(([id, protocol]) => (
                <option key={id} value={id}>
                  {protocolLabel(protocol)} · {id.slice(0, 8)}
                </option>
              ))}
            </select>
            <span className="ml-auto text-sp-11 text-sp-muted tabular-nums">
              {filtered.length}/{events.length} events · {formatBytes(totalBytes)}
              {evicted > 0 && ` · ${evicted} evicted`}
            </span>
          </div>
        </div>
        <div className="relative min-h-0 flex-1">
          <div ref={follow.ref} onScroll={follow.onScroll} className="h-full overflow-y-auto">
            {events.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 px-4 text-center text-muted-foreground">
                <Waypoints className="h-5 w-5 mb-2 text-sp-dim" />
                <p className="text-sm font-medium">No stream events yet</p>
                <p className="text-xs mt-1">
                  Every open connection's traffic in arrival order: WebSocket, Socket.IO, SSE,
                  Kafka, MQTT, gRPC streams and GraphQL subscriptions. It lasts until you reload.
                </p>
              </div>
            ) : filtered.length === 0 ? (
              <div className="py-8 text-center text-sp-11 text-muted-foreground">
                <p>No matching events</p>
                <button
                  type="button"
                  className="mt-2 text-primary underline"
                  onClick={clearFilters}
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <>
                {filtered.length > rendered.length && (
                  <p className="px-3 py-1 text-sp-11 text-sp-muted">
                    Showing the latest {rendered.length} of {filtered.length} matches — narrow the
                    filters or export to see all.
                  </p>
                )}
                {rendered.map(renderRow)}
              </>
            )}
          </div>
          <JumpToLatestPill visible={follow.showJump} onClick={follow.jumpToLatest} />
        </div>
      </div>

      <div className="w-[340px] shrink-0 flex flex-col min-w-0 max-sm:h-2/5 max-sm:w-full">
        {selected ? (
          <>
            <div className="px-3 py-2 border-b border-border flex items-center gap-2 text-xs">
              <DirectionIcon direction={selected.direction} />
              <span className="font-semibold uppercase">{protocolLabel(selected.protocol)}</span>
              <span className="text-muted-foreground">{formatBytes(selected.size)}</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-sp-11 ml-auto"
                onClick={() => setAnchorId(anchorId === selected.id ? null : selected.id)}
                aria-pressed={anchorId === selected.id}
                title="Measure every other event's time relative to this one"
              >
                <Anchor className="h-3 w-3" />
                {anchorId === selected.id ? 'Clear anchor' : 'Set anchor'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-sp-11"
                onClick={() => handleCopy(selected)}
              >
                <Copy className="h-3 w-3" />
                Copy
              </Button>
            </div>
            <ScrollArea className="flex-1">
              <dl className="px-3 py-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sp-11 font-mono">
                <dt className="text-muted-foreground">time</dt>
                <dd>{new Date(selected.ts).toISOString()}</dd>
                <dt className="text-muted-foreground">connection</dt>
                <dd className="truncate">{selected.connectionId}</dd>
                <dt className="text-muted-foreground">kind</dt>
                <dd>{selected.kind}</dd>
                {selected.label && (
                  <>
                    <dt className="text-muted-foreground">label</dt>
                    <dd className="truncate">{selected.label}</dd>
                  </>
                )}
                {Object.entries(selected.meta).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="truncate">{String(v)}</dd>
                  </div>
                ))}
              </dl>
              <pre className="px-3 pb-3 text-sp-11 font-mono whitespace-pre-wrap wrap-break-word leading-relaxed">
                {selected.payload || <span className="text-muted-foreground">(empty payload)</span>}
              </pre>
              {selected.truncated && (
                <p className="px-3 pb-3 text-sp-11 text-sp-muted">Preview truncated at 64 KB.</p>
              )}
            </ScrollArea>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
            <Waypoints className="h-6 w-6 mb-2 text-sp-dim" />
            <p className="text-xs">Select an event to inspect it</p>
          </div>
        )}
      </div>
    </div>
  );
}
