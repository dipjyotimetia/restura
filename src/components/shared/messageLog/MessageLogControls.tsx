import {
  AlertCircle,
  ArrowDown,
  ChevronDown,
  Download,
  Pause,
  Play,
  Search,
  Trash2,
} from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { DESKTOP_RELEASES_URL } from '@/components/shared/DesktopOnlyBadge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MAX_MESSAGES_PER_CONNECTION } from '@/lib/shared/message-cap';
import {
  exportLog,
  type LogDirection,
  type LogEntry,
  splitAtCutoff,
} from '@/lib/shared/messageLog';
import { downloadFileName } from '@/lib/shared/responseFiles';
import { cn } from '@/lib/shared/utils';

/**
 * Freeze a live list: while frozen, `visible` holds only what had arrived at
 * freeze time and `newCount` reports what arrived since. It's a time cutoff,
 * not a snapshot, so search and filter changes still apply while frozen.
 * Nothing is dropped — unfreezing shows everything still in the (capped) log.
 */
export function useFrozenView<T extends { timestamp: number }>(entries: T[], frozen: boolean) {
  const [frozenAt, setFrozenAt] = useState<number | null>(() => (frozen ? Date.now() : null));
  const [prevFrozen, setPrevFrozen] = useState(frozen);
  // Set the cutoff during render (not in an effect) so the first frozen
  // render is already cut off — React re-renders before painting.
  if (frozen !== prevFrozen) {
    setPrevFrozen(frozen);
    setFrozenAt(frozen ? Date.now() : null);
  }
  return useMemo(() => splitAtCutoff(entries, frozenAt), [entries, frozenAt]);
}

/** One control of a log's toolbar row. */
export const LOG_ICON_BUTTON =
  'inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-sp-btn px-1.5 text-sp-12 text-sp-muted hover:bg-sp-hover hover:text-sp-text disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent';

/** Pause / resume the view; shows how many messages arrived while paused. */
export function FreezeToggle({
  frozen,
  newCount,
  onChange,
}: {
  frozen: boolean;
  newCount: number;
  onChange: (frozen: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!frozen)}
      aria-pressed={frozen}
      aria-label={frozen ? 'Resume updates' : 'Pause updates'}
      title={frozen ? 'Resume updates' : 'Pause updates. The connection stays open.'}
      className={cn(LOG_ICON_BUTTON, frozen && 'text-warning')}
    >
      {frozen ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
      {frozen && newCount > 0 && (
        <span className="whitespace-nowrap tabular-nums">{newCount} new</span>
      )}
    </button>
  );
}

/** Export the log as pretty JSON or NDJSON, named after the connection. */
export function LogExportMenu({
  entries,
  name,
  meta,
  label = 'Download messages',
  disabled = false,
}: {
  entries: () => LogEntry[];
  name: string;
  meta?: Record<string, unknown>;
  /** Accessible name; defaults to the one the WebSocket client has always used. */
  label?: string;
  disabled?: boolean;
}) {
  const download = (format: 'json' | 'ndjson') => {
    const text = exportLog(entries(), format, meta);
    const blob = new Blob([text], {
      type: format === 'json' ? 'application/json' : 'application/x-ndjson',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadFileName(name, format);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          disabled={disabled}
          className={LOG_ICON_BUTTON}
        >
          <Download className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => download('json')}>Export as JSON</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => download('ndjson')}>Export as NDJSON</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface LogFilterOption<F extends string> {
  value: F;
  label: string;
}

interface LogToolbarProps<F extends string> {
  noun?: 'message' | 'event';
  query: string;
  onQueryChange: (query: string) => void;
  /** What the search looks at when that is not obvious, e.g. "Search topic, key, value". */
  searchPlaceholder?: string;
  filter: F;
  onFilterChange: (filter: F) => void;
  /** The first option is the one that shows everything. */
  filterOptions: ReadonlyArray<LogFilterOption<F>>;
  filterLabel?: string;
  frozen: boolean;
  newCount: number;
  onFrozenChange: (frozen: boolean) => void;
  exportEntries: () => LogEntry[];
  exportName: string;
  exportMeta?: Record<string, unknown>;
  exportDisabled?: boolean;
  onClear: () => void;
  hasEntries: boolean;
  /** Between pause and export, e.g. the assertion editor. */
  children?: ReactNode;
}

/**
 * The one toolbar row of every message log: search, filter, pause, export, clear.
 * Shown from the first message on, or while a filter is active.
 */
export function LogToolbar<F extends string>({
  noun = 'message',
  query,
  onQueryChange,
  searchPlaceholder = 'Search',
  filter,
  onFilterChange,
  filterOptions,
  filterLabel = `Filter ${noun}s`,
  frozen,
  newCount,
  onFrozenChange,
  exportEntries,
  exportName,
  exportMeta,
  exportDisabled = false,
  onClear,
  hasEntries,
  children,
}: LogToolbarProps<F>) {
  // Nothing to search, pause or export yet. Hidden in place, so the first row
  // moves nothing; the assertion editor stays, as it is set before messages arrive.
  const idle = !hasEntries && !query && !frozen && filter === filterOptions[0]?.value;
  return (
    <div
      className="flex shrink-0 items-center gap-1 border-b border-sp-line px-2 py-1.5"
      style={idle ? { visibility: 'hidden' } : undefined}
    >
      <label className="relative min-w-0 flex-1">
        <Search
          className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sp-dim"
          aria-hidden="true"
        />
        <input
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={searchPlaceholder}
          aria-label={`Search ${noun}s`}
          className="h-7 w-full rounded-sp-btn bg-sp-field pl-7 pr-2 text-sp-12 text-sp-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent"
        />
      </label>
      <div className="relative inline-flex w-28 shrink-0">
        {/* Native select, drawn without the OS chrome so it matches the search box. */}
        <select
          value={filter}
          onChange={(e) => onFilterChange(e.target.value as F)}
          aria-label={filterLabel}
          className="h-7 w-full cursor-pointer appearance-none truncate rounded-sp-btn bg-sp-field pl-2 pr-6 text-sp-12 text-sp-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent"
        >
          {filterOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute right-1.5 top-1/2 size-3.5 -translate-y-1/2 text-sp-dim"
        />
      </div>
      <FreezeToggle frozen={frozen} newCount={newCount} onChange={onFrozenChange} />
      <div className="contents" style={{ visibility: 'visible' }}>
        {children}
      </div>
      <LogExportMenu
        entries={exportEntries}
        name={exportName}
        label={`Download ${noun}s`}
        disabled={exportDisabled}
        {...(exportMeta ? { meta: exportMeta } : {})}
      />
      <button
        type="button"
        onClick={onClear}
        disabled={!hasEntries}
        aria-label={`Clear ${noun}s`}
        title={`Clear ${noun}s`}
        className={LOG_ICON_BUTTON}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

const DIRECTION_LABELS: Record<LogDirection | 'all', string> = {
  all: 'All',
  in: 'Received',
  out: 'Sent',
  system: 'System',
  error: 'Errors',
};

/** `LogToolbar` filtering by the generic log directions (gRPC, GraphQL, HTTP streams). */
export function MessageLogToolbar({
  direction,
  onDirectionChange,
  directions,
  ...rest
}: Omit<
  LogToolbarProps<LogDirection | 'all'>,
  'filter' | 'onFilterChange' | 'filterOptions' | 'noun' | 'searchPlaceholder' | 'children'
> & {
  direction: LogDirection | 'all';
  onDirectionChange: (d: LogDirection | 'all') => void;
  directions: ReadonlyArray<LogDirection>;
}) {
  const options = useMemo(
    () =>
      (['all', ...directions] as const).map((value) => ({ value, label: DIRECTION_LABELS[value] })),
    [directions]
  );
  return (
    <LogToolbar
      filter={direction}
      onFilterChange={onDirectionChange}
      filterOptions={options}
      {...rest}
    />
  );
}

/** Floating "Jump to latest" pill for a log the user has scrolled up in (see useStickToBottom). */
export function JumpToLatestPill({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  if (!visible) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      className="absolute right-3 bottom-3 z-10 flex items-center gap-1 sp-overlay h-7 rounded-sp-btn px-2.5 text-sp-11 font-medium text-sp-text hover:text-sp-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
    >
      <ArrowDown className="h-3 w-3" aria-hidden="true" /> Jump to latest
    </button>
  );
}

/** Says that older rows are gone, once the rolling log cap has evicted some. */
export function DroppedNotice({
  dropped,
  max = MAX_MESSAGES_PER_CONNECTION,
  noun = 'message',
}: {
  dropped: number | undefined;
  max?: number;
  noun?: 'message' | 'event';
}) {
  if (!dropped) return null;
  return (
    <div className="shrink-0 border-b border-sp-line px-3 py-1 text-sp-11 text-sp-muted">
      Showing the last {max.toLocaleString()} {noun}s. Older ones removed:{' '}
      {dropped.toLocaleString()}.
    </div>
  );
}

interface ErrorLike {
  direction: string;
  error?: string;
  timestamp: number;
}

/**
 * The newest error a connect attempt produced, for an inline banner. Errors
 * from before the last `markAttempt()` are ignored, so the banner clears as
 * soon as the user tries again; it also hides while connecting or connected.
 */
export function useConnectAttemptError(
  connectionId: string | undefined,
  messages: readonly ErrorLike[] | undefined,
  status: string | undefined
) {
  const [attempt, setAttempt] = useState<{ id: string; at: number } | null>(null);
  const error = useMemo(() => {
    if (!attempt || attempt.id !== connectionId || !messages) return null;
    if (status === 'connected' || status === 'connecting') return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || m.timestamp < attempt.at) break;
      if (m.direction === 'system' && m.error) return m.error;
    }
    return null;
  }, [attempt, connectionId, messages, status]);
  const markAttempt = () => {
    if (connectionId) setAttempt({ id: connectionId, at: Date.now() });
  };
  return { error, markAttempt };
}

/** Inline alert under a connection bar showing why the last connect failed. */
export function ConnectErrorBanner({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex shrink-0 items-start gap-2 rounded-sp-btn px-3 py-2 text-sp-12 text-sp-text"
      style={{ background: 'color-mix(in oklch, var(--color-danger) 12%, transparent)' }}
    >
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
      <span className="min-w-0 break-words">
        <span className="font-medium">Connection failed: </span>
        {error}
      </span>
    </div>
  );
}

/** Shown instead of a protocol that only the desktop app can run (Kafka, MQTT). */
export function DesktopOnlyPanel({ protocol }: { protocol: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-sp-13 text-sp-text">{protocol} needs the desktop app.</p>
      <Button asChild variant="outline" size="sm">
        <a href={DESKTOP_RELEASES_URL} target="_blank" rel="noopener noreferrer">
          Download desktop app
        </a>
      </Button>
    </div>
  );
}
