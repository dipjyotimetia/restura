'use client';

import { RefreshCw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { HelpTip, MethodChip, ProtoChip } from '@/components/ui/spatial';
import {
  formatLongTimestamp,
  getStatusTextColor,
  httpLikeStatus,
} from '@/lib/shared/console-format';
import { sanitizeConsoleText, sanitizeConsoleUrl } from '@/lib/shared/console-sanitization';
import { getElectronAPI } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import { diskEntryToHttpRequest, useConsoleStore } from '@/store/useConsoleStore';
import { ConsoleEmpty } from './ConsoleEmpty';
import { openHttpDraft } from './openDraft';

type DiskLogEntry = Awaited<
  ReturnType<NonNullable<ReturnType<typeof getElectronAPI>>['log']['getHistory']>
>[number];

/** `key` tells apart two sends of the same URL in the same millisecond. */
type DiskRow = DiskLogEntry & { key: string };

const DISK_LOG_HELP =
  'HTTP, GraphQL, gRPC, Kafka and MQTT requests from this desktop app: method, URL without its query string, status and time. Headers and bodies are never stored.';

const PAGE_SIZE = 50;
/** The most the log channel returns in one read. */
const MAX_HISTORY = 1000;
/** The main process appends after the response; give the write a moment. */
const REFRESH_DELAY_MS = 400;

/** Kafka and MQTT log a session, not a response: status 0 without an error is a success. */
function diskStatus(entry: DiskRow): { text: string; code: number } {
  const broker = entry.protocol === 'kafka' || entry.protocol === 'mqtt';
  if (broker && entry.status === 0 && entry.error === undefined) return { text: 'OK', code: 200 };
  const code = httpLikeStatus(entry.protocol, entry.status);
  return { text: code === 0 ? 'Failed' : String(code), code };
}

function toRows(data: readonly DiskLogEntry[]): DiskRow[] {
  const seen = new Map<string, number>();
  const rows = data.map((entry) => {
    const base = `${entry.ts} ${entry.method} ${entry.url}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return {
      ...entry,
      key: `${base} ${count}`,
      url: sanitizeConsoleUrl(entry.url),
      ...(entry.error !== undefined && { error: sanitizeConsoleText(entry.error) }),
    };
  });
  // The file is append-only; the newest line goes first.
  return rows.reverse();
}

export default function DiskTab() {
  const [entries, setEntries] = useState<DiskRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // A new Network entry means a send just finished, so the file has a new line.
  const newestEntryId = useConsoleStore((s) => s.entries[0]?.id);

  const reload = useCallback(async () => {
    const api = getElectronAPI();
    if (!api) return;
    setLoading(true);
    try {
      setEntries(toRows(await api.log.getHistory(pageSize)));
    } catch (err) {
      console.error('Failed to load disk log:', err);
      toast.error('Could not load disk log');
    } finally {
      setLoading(false);
    }
  }, [pageSize]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (newestEntryId === undefined) return;
    const timer = setTimeout(() => void reload(), REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [newestEntryId, reload]);

  const filtered = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return entries;
    return entries.filter((entry) => {
      const text = [
        entry.method,
        entry.url,
        entry.protocol,
        diskStatus(entry).text,
        entry.error ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [entries, search]);

  const selected = entries.find((entry) => entry.key === selectedKey);
  const selectedStatus = selected && diskStatus(selected);

  const handleClear = async () => {
    const api = getElectronAPI();
    if (!api) return;
    try {
      await api.log.clear();
      setEntries([]);
      setSelectedKey(null);
      toast.success('Disk log cleared');
    } catch (err) {
      console.error('Failed to clear disk log:', err);
      toast.error('Could not clear disk log');
    }
  };

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('URL copied');
    } catch {
      toast.error('Failed to copy');
    }
  };

  if (loading && entries.length === 0) {
    return <ConsoleEmpty message="Loading disk log…" />;
  }

  if (entries.length === 0) {
    return (
      <ConsoleEmpty message="Disk log is empty" help={DISK_LOG_HELP}>
        <Button variant="outline" size="sm" onClick={reload}>
          Reload disk log
        </Button>
      </ConsoleEmpty>
    );
  }

  return (
    <div className="flex h-full max-sm:flex-col">
      <div className="w-[320px] border-r border-border flex-shrink-0 max-sm:h-1/2 max-sm:w-full max-sm:border-r-0 max-sm:border-b flex flex-col">
        <div className="flex items-center gap-1 px-2 py-1.5 border-b border-border">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter disk log"
              aria-label="Filter disk log"
              className="h-7 pl-7 text-xs"
            />
          </div>
          <HelpTip label="the disk log">{DISK_LOG_HELP}</HelpTip>
          <Button
            variant="ghost"
            size="icon"
            onClick={reload}
            className="h-7 w-7 shrink-0"
            title="Reload disk log"
            aria-label="Reload disk log"
          >
            <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={handleClear}
            className="h-7 w-7 shrink-0"
            title="Clear disk log file"
            aria-label="Clear disk log file"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
          </Button>
        </div>
        <ScrollArea className="min-h-0 flex-1 [&>[data-radix-scroll-area-viewport]>div]:block!">
          {filtered.length === 0 && (
            <p className="py-8 text-center text-sp-11 text-muted-foreground">
              No matching requests
            </p>
          )}
          {filtered.map((entry) => {
            const isSelected = entry.key === selectedKey;
            const displayStatus = diskStatus(entry);
            return (
              <button
                key={entry.key}
                type="button"
                onClick={() => setSelectedKey(entry.key)}
                aria-pressed={isSelected}
                aria-label={`${entry.method} ${entry.url}`}
                className={cn(
                  'w-full text-left px-3 py-2 border-b border-border/50 hover:bg-sp-hover transition-colors',
                  isSelected && 'bg-sp-active hover:bg-sp-active'
                )}
              >
                <div className="flex items-center gap-2 mb-0.5">
                  <MethodChip
                    method={entry.method}
                    size="sm"
                    title={entry.method}
                    className="min-w-0 shrink"
                  />
                  <span
                    className={cn(
                      'shrink-0 text-xs font-medium tabular-nums',
                      getStatusTextColor(displayStatus.code)
                    )}
                  >
                    {displayStatus.text}
                  </span>
                  {entry.protocol !== 'http' && (
                    <ProtoChip protocol={entry.protocol} className="shrink-0" />
                  )}
                  <span className="shrink-0 text-sp-11 text-muted-foreground ml-auto">
                    {formatLongTimestamp(entry.ts)}
                  </span>
                </div>
                <div className="text-xs text-sp-muted truncate font-mono" title={entry.url}>
                  {entry.url}
                </div>
                <div className="text-sp-11 text-muted-foreground">{entry.durationMs}ms</div>
              </button>
            );
          })}
          {entries.length >= pageSize && pageSize < MAX_HISTORY && (
            <button
              type="button"
              className="w-full text-center text-sp-11 text-primary py-2 hover:bg-sp-hover"
              onClick={() => setPageSize((n) => Math.min(MAX_HISTORY, n + PAGE_SIZE))}
            >
              Show more
            </button>
          )}
        </ScrollArea>
      </div>

      <div className="flex-1 min-w-0 min-h-0 overflow-y-auto p-4">
        {selected ? (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <MethodChip method={selected.method} size="sm" />
              <span
                className={cn(
                  'font-medium tabular-nums',
                  getStatusTextColor(selectedStatus?.code ?? 0)
                )}
              >
                {selectedStatus?.text}
              </span>
              {selected.protocol !== 'http' && <ProtoChip protocol={selected.protocol} />}
              <span className="text-muted-foreground">{selected.durationMs}ms</span>
              <span className="text-muted-foreground ml-auto">
                {formatLongTimestamp(selected.ts)}
              </span>
            </div>
            <div className="font-mono break-all bg-sp-surface-lo rounded-sp-btn p-2">
              {selected.url}
            </div>
            {selected.error && (
              <div className="text-danger bg-danger/5 rounded-sp-btn p-2 font-mono break-words">
                {selected.error}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1">
              {selected.protocol === 'http' && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    openHttpDraft(diskEntryToHttpRequest(selected.method, selected.url))
                  }
                >
                  Open copy in new tab
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => handleCopyUrl(selected.url)}>
                Copy URL
              </Button>
            </div>
          </div>
        ) : (
          <ConsoleEmpty message="Select a request to see its details" />
        )}
      </div>
    </div>
  );
}
