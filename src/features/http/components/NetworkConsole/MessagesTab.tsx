'use client';

import { ArrowDownLeft, ArrowUpRight, Download, Info, Layers, Search, X } from 'lucide-react';
import { memo, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type LogRowProps, LogRows } from '@/components/shared/messageLog/LogRows';
import { JumpToLatestPill } from '@/components/shared/messageLog/MessageLogControls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ProtoChip, protocolLabel } from '@/components/ui/spatial';
import { useStickToBottom } from '@/hooks/useStickToBottom';
import { downloadExportFile, entriesToNdjson } from '@/lib/shared/console-export';
import { formatBytes, formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import { type ConsoleFrame, type FrameProtocol, useConsoleStore } from '@/store/useConsoleStore';
import { ConsoleEmpty } from './ConsoleEmpty';
import { filterChip } from './filterChip';

const frameBytes = (frame: ConsoleFrame): number =>
  frame.bytes ?? (frame.payload ? new Blob([frame.payload]).size : 0);

function directionIcon(direction: ConsoleFrame['direction']) {
  if (direction === 'in') return <ArrowDownLeft className="h-3.5 w-3.5 text-success" />;
  if (direction === 'out') return <ArrowUpRight className="h-3.5 w-3.5 text-info" />;
  return <Info className="h-3.5 w-3.5 text-muted-foreground" />;
}

function directionColor(direction: ConsoleFrame['direction']) {
  if (direction === 'in') return 'text-success';
  if (direction === 'out') return 'text-info';
  return 'text-muted-foreground';
}

// Row reused by both the flat list and the grouped buckets. System frames
// (connect / disconnect / errors) get a subtle background tint so lifecycle
// events are scannable amid normal traffic.
const MessageRow = memo(function MessageRow({
  item: frame,
  selected,
  onSelect,
}: LogRowProps<ConsoleFrame>) {
  const isSystem = frame.direction === 'system';
  const preview = frame.payload.length > 80 ? `${frame.payload.slice(0, 80)}…` : frame.payload;
  return (
    <button
      type="button"
      onClick={() => onSelect(frame.id)}
      aria-pressed={selected}
      aria-label={`${frame.direction} ${frame.protocol} message${frame.label ? `: ${frame.label}` : ''}`}
      className={cn(
        'w-full text-left px-3 py-1.5 border-b border-border/50 hover:bg-sp-hover transition-colors',
        selected && 'bg-sp-active hover:bg-sp-active',
        isSystem && !selected && 'bg-sp-surface-lo'
      )}
    >
      <div className="flex items-center gap-2 mb-0.5">
        {directionIcon(frame.direction)}
        <ProtoChip protocol={frame.protocol} className="shrink-0" />
        {frame.label && (
          <span className="text-sp-11 font-mono text-sp-muted truncate max-w-[120px]">
            {frame.label}
          </span>
        )}
        <span className="shrink-0 text-sp-11 text-muted-foreground ml-auto tabular-nums">
          {formatClockTime(frame.timestamp)}
        </span>
      </div>
      <div className={cn('text-sp-11 font-mono truncate', directionColor(frame.direction))}>
        {preview || <span className="text-muted-foreground">(empty)</span>}
      </div>
    </button>
  );
});

/**
 * A number that grows with every arrival. The buffer is capped, so its length
 * stops changing once full; the newest frame's id does not.
 */
function useArrivals(newestId: string | undefined): number {
  const seen = useRef({ id: newestId, count: newestId === undefined ? 0 : 1 });
  if (seen.current.id !== newestId) {
    seen.current = { id: newestId, count: newestId === undefined ? 0 : seen.current.count + 1 };
  }
  return seen.current.count;
}

export default function MessagesTab() {
  // Scoped subscription — keeps entry-list churn (and search-filter keystrokes
  // in the Network tab) from re-rendering this tab.
  const frames = useConsoleStore((s) => s.frames);
  const [search, setSearch] = useState('');
  const [protocolFilter, setProtocolFilter] = useState<FrameProtocol | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [groupByConnection, setGroupByConnection] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return frames.filter((f) => {
      if (protocolFilter !== 'all' && f.protocol !== protocolFilter) return false;
      if (!q) return true;
      return (
        f.payload.toLowerCase().includes(q) ||
        (f.label ?? '').toLowerCase().includes(q) ||
        (f.connectionId ?? '').toLowerCase().includes(q)
      );
    });
  }, [frames, search, protocolFilter]);

  const follow = useStickToBottom(useArrivals(filtered.at(-1)?.id));

  // Only protocols that produced a frame get a chip, plus the active filter so
  // it can always be switched off.
  const protocols = useMemo(() => {
    const present = new Set<FrameProtocol>();
    for (const f of frames) present.add(f.protocol);
    if (protocolFilter !== 'all') present.add(protocolFilter);
    return [...present];
  }, [frames, protocolFilter]);

  // Distinct connections present — the Group-by toggle only earns its space
  // when more than one connection has ever produced a frame.
  const connectionCount = useMemo(() => {
    const s = new Set<string>();
    for (const f of frames) s.add(f.connectionId ?? '');
    return s.size;
  }, [frames]);

  // Grouped view: frames bucketed by connectionId, each bucket newest-last.
  // Buckets themselves are ordered by their *first* frame so the connection
  // that connected earliest appears first.
  const grouped = useMemo(() => {
    if (!groupByConnection) return null;
    const map = new Map<string, ConsoleFrame[]>();
    for (const f of filtered) {
      const key = f.connectionId ?? '(no connection)';
      let bucket = map.get(key);
      if (!bucket) {
        bucket = [];
        map.set(key, bucket);
      }
      bucket.push(f);
    }
    return [...map.entries()].map(([id, items]) => ({ id, items }));
  }, [filtered, groupByConnection]);

  const selectedFrame = selectedId ? frames.find((f) => f.id === selectedId) : undefined;

  if (frames.length === 0) {
    return (
      <ConsoleEmpty
        message="No messages yet"
        help="Messages from WebSocket, Socket.IO, SSE, Kafka and MQTT connections, gRPC streams and GraphQL subscriptions. They are gone after a reload."
      />
    );
  }

  const handleCopy = async (frame: ConsoleFrame) => {
    try {
      await navigator.clipboard.writeText(frame.payload);
      toast.success('Message copied');
    } catch {
      toast.error('Failed to copy');
    }
  };

  const handleExport = () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    downloadExportFile({
      filename: `restura-messages-${stamp}.ndjson`,
      mimeType: 'application/x-ndjson',
      contents: entriesToNdjson([], filtered),
      excludedEntries: 0,
    });
    toast.success(`Exported ${filtered.length} messages`);
  };

  return (
    <div className="flex h-full max-sm:flex-col">
      {/* List */}
      <div className="w-[320px] border-r border-border flex-shrink-0 max-sm:h-1/2 max-sm:w-full max-sm:border-r-0 max-sm:border-b flex flex-col">
        <div className="p-2 border-b border-border space-y-1.5">
          <div className="flex items-center gap-1">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter messages"
                aria-label="Filter messages"
                className="h-7 pl-7 pr-7 text-xs"
              />
              {search && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 h-6 w-6"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                >
                  <X className="h-3 w-3" />
                </Button>
              )}
            </div>
            {/* Only useful once a second connection has produced a frame. */}
            {connectionCount > 1 && (
              <Button
                variant="ghost"
                size="icon"
                className={cn('h-7 w-7 shrink-0', groupByConnection && 'bg-sp-active text-sp-text')}
                onClick={() => setGroupByConnection((v) => !v)}
                aria-pressed={groupByConnection}
                aria-label="Group by connection"
                title="Group by connection"
              >
                <Layers className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              onClick={handleExport}
              disabled={filtered.length === 0}
              aria-label="Export messages"
              title="Export the messages shown (NDJSON)"
            >
              <Download className="h-3.5 w-3.5" />
            </Button>
          </div>
          {(protocols.length > 1 || protocolFilter !== 'all') && (
            <div className="flex flex-wrap gap-1">
              {(['all', ...protocols] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setProtocolFilter(value)}
                  aria-pressed={protocolFilter === value}
                  className={filterChip(protocolFilter === value)}
                >
                  {value === 'all' ? 'All' : protocolLabel(value)}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="relative min-h-0 flex-1">
          <div ref={follow.ref} onScroll={follow.onScroll} className="h-full overflow-y-auto">
            {filtered.length === 0 ? (
              <ConsoleEmpty message="No matching messages" />
            ) : grouped ? (
              grouped.map((group) => (
                <div key={group.id}>
                  <div
                    role="heading"
                    aria-level={3}
                    className="sticky top-0 z-[1] flex items-center gap-2 px-3 py-1 bg-sp-solid border-b border-border/60 text-sp-11 text-muted-foreground"
                  >
                    <span className="shrink-0">
                      {group.items[0] ? protocolLabel(group.items[0].protocol) : ''}
                    </span>
                    <span className="truncate font-mono" title={group.id}>
                      {group.id}
                    </span>
                  </div>
                  <LogRows
                    items={group.items}
                    Row={MessageRow}
                    rowHeight={48}
                    selectedId={selectedId}
                    onSelect={setSelectedId}
                  />
                </div>
              ))
            ) : (
              <LogRows
                items={filtered}
                Row={MessageRow}
                rowHeight={48}
                selectedId={selectedId}
                onSelect={setSelectedId}
              />
            )}
          </div>
          <JumpToLatestPill visible={follow.showJump} onClick={follow.jumpToLatest} />
        </div>
      </div>

      {/* Detail */}
      <div className="flex-1 min-w-0 min-h-0">
        {selectedFrame ? (
          <div className="h-full flex flex-col">
            <div className="px-4 py-2 border-b border-border flex items-center gap-2 text-xs">
              {directionIcon(selectedFrame.direction)}
              <span className="font-semibold">{protocolLabel(selectedFrame.protocol)}</span>
              {selectedFrame.label && (
                <span className="font-mono text-muted-foreground">{selectedFrame.label}</span>
              )}
              <span className="text-muted-foreground ">
                {formatClockTime(selectedFrame.timestamp)}
              </span>
              {/* System frames are lifecycle markers (connect / disconnect /
                  stream open-close), not wire payloads — a byte size for them
                  is meaningless, so only show it for in/out data frames. */}
              {selectedFrame.direction !== 'system' && (
                <span className="text-muted-foreground">
                  {formatBytes(frameBytes(selectedFrame))}
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto"
                onClick={() => handleCopy(selectedFrame)}
              >
                Copy message
              </Button>
            </div>
            <ScrollArea className="flex-1">
              <pre className="p-4 text-sp-11 font-mono whitespace-pre-wrap wrap-break-word leading-relaxed">
                {selectedFrame.payload || (
                  <span className="text-muted-foreground">(empty payload)</span>
                )}
              </pre>
              {selectedFrame.connectionId && (
                <div className="px-4 pb-4 text-sp-11 text-muted-foreground">
                  Connection <span className="font-mono">{selectedFrame.connectionId}</span>
                </div>
              )}
            </ScrollArea>
          </div>
        ) : (
          <ConsoleEmpty message="Select a message to see it in full" />
        )}
      </div>
    </div>
  );
}
