import { ChevronDown, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { LogLiveSummary } from '@/components/shared/messageLog/LogLiveSummary';
import {
  DroppedNotice,
  FreezeToggle,
  JumpToLatestPill,
  LogExportMenu,
  useFrozenView,
} from '@/components/shared/messageLog/MessageLogControls';
import { Floater } from '@/components/ui/spatial';
import { sseToLogEntries } from '@/features/sse/lib/sseLogExport';
import type { SseLogEntry } from '@/features/sse/store/useSseStore';
import { appendedVersion, useStickToBottom } from '@/hooks/useStickToBottom';
import { formatClockTime } from '@/lib/shared/console-format';
import { useRapidAppendFlag } from '@/lib/shared/useRapidAppendFlag';
import { cn } from '@/lib/shared/utils';

export interface SseEventTimelineProps {
  log: SseLogEntry[];
  searchQuery: string;
  onSearchChange: (q: string) => void;
  eventNameFilter: string;
  onEventNameFilterChange: (v: string) => void;
  eventNames: string[];
  onClearLog: () => void;
  /** Base file name for exports, e.g. the stream URL's host. */
  exportName?: string;
  /** Entries the 1,000-entry cap has evicted since the last clear. */
  droppedCount?: number;
}

interface EventStyle {
  color: string;
  bg: string;
  border: string;
}

/** Map of event-type → spatial color (per design handoff §9). */
const EVENT_STYLES: Record<string, EventStyle> = {
  message: {
    color: 'var(--color-info)',
    bg: 'color-mix(in srgb, var(--color-info) 16%, transparent)',
    border: 'color-mix(in srgb, var(--color-info) 32%, transparent)',
  },
  progress: {
    color: 'var(--color-success)',
    bg: 'color-mix(in srgb, var(--color-success) 16%, transparent)',
    border: 'color-mix(in srgb, var(--color-success) 32%, transparent)',
  },
  token: {
    color: 'var(--color-proto-ws)',
    bg: 'color-mix(in srgb, var(--color-proto-ws) 16%, transparent)',
    border: 'color-mix(in srgb, var(--color-proto-ws) 32%, transparent)',
  },
  done: {
    color: 'var(--color-warning)',
    bg: 'color-mix(in srgb, var(--color-warning) 18%, transparent)',
    border: 'color-mix(in srgb, var(--color-warning) 32%, transparent)',
  },
};

const DEFAULT_STYLE: EventStyle = {
  color: 'var(--color-neutral)',
  bg: 'color-mix(in srgb, var(--color-neutral) 16%, transparent)',
  border: 'color-mix(in srgb, var(--color-neutral) 32%, transparent)',
};

function styleFor(eventName: string): EventStyle {
  return EVENT_STYLES[eventName.toLowerCase()] ?? DEFAULT_STYLE;
}

function LegendDot({ name }: { name: string }) {
  const s = styleFor(name);
  return (
    <span className="inline-flex items-center gap-1 text-sp-11 text-sp-muted">
      <span
        aria-hidden="true"
        className="inline-block h-2 w-2 rounded-full"
        style={{ background: s.color }}
      />
      <span className="font-mono">{name}</span>
    </span>
  );
}

export function SseEventTimeline({
  log,
  searchQuery,
  onSearchChange,
  eventNameFilter,
  onEventNameFilterChange,
  eventNames,
  onClearLog,
  exportName = 'sse-stream',
  droppedCount,
}: SseEventTimelineProps) {
  const [frozen, setFrozen] = useState(false);
  const { visible, newCount } = useFrozenView(log, frozen);
  // Suppresses per-row entry animation while events arrive faster than ~10/s
  // (token streams would otherwise animate every chunk).
  const rapidStream = useRapidAppendFlag(log.length);

  // Follow new entries only while the user is at the bottom; otherwise offer
  // a "Jump to latest" pill instead of yanking the scroll position.
  const stick = useStickToBottom<HTMLDivElement>(appendedVersion(visible.length, droppedCount));

  return (
    <Floater
      radius="panel"
      elevation="float"
      className="relative flex flex-col overflow-hidden h-full"
      style={{ flex: 1.4, minWidth: 0 }}
    >
      {/* Header: title + legend + filters */}
      <div className="@container flex items-center gap-3 px-4 h-11 border-b border-sp-line shrink-0 min-w-0">
        <span className="sp-label shrink-0">Event timeline</span>
        <div className="hidden @3xl:flex items-center gap-3 ml-2">
          <LegendDot name="message" />
          <LegendDot name="progress" />
          <LegendDot name="token" />
          <LegendDot name="done" />
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <div className="inline-flex min-w-0 items-center gap-1.5 h-7 px-2 rounded-sp-btn border border-sp-line bg-sp-surface-lo">
            <Search className="h-3.5 w-3.5 text-sp-dim" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search"
              aria-label="Search events"
              className="bg-transparent outline-none text-sp-12 text-sp-text placeholder:text-sp-dim w-20 @xl:w-40"
            />
          </div>
          {/* Native select (keeps keyboard/AT behaviour and selectOptions in
              tests), drawn without the OS chrome so it matches the search box. */}
          <div className="relative inline-flex">
            <select
              value={eventNameFilter}
              onChange={(e) => onEventNameFilterChange(e.target.value)}
              aria-label="Filter by event name"
              className="h-7 appearance-none pl-2 pr-6 rounded-sp-btn border border-sp-line bg-sp-surface-lo text-sp-12 text-sp-text outline-none hover:border-sp-line-strong focus:border-sp-accent cursor-pointer"
            >
              <option value="all">All events</option>
              {eventNames.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute right-1.5 top-1/2 size-3.5 -translate-y-1/2 text-sp-dim"
            />
          </div>
          <FreezeToggle frozen={frozen} newCount={newCount} onChange={setFrozen} />
          <LogExportMenu
            entries={() => sseToLogEntries(log)}
            name={exportName}
            meta={{ protocol: 'sse' }}
            label="Download events"
          />
          <button
            type="button"
            onClick={onClearLog}
            disabled={log.length === 0 && !droppedCount}
            aria-label="Clear log"
            title="Clear log"
            className="h-7 w-7 inline-flex items-center justify-center rounded-sp-btn text-sp-dim hover:text-sp-text hover:bg-sp-hover transition-colors disabled:opacity-50 disabled:pointer-events-none"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <DroppedNotice dropped={droppedCount} />
      <LogLiveSummary count={appendedVersion(log.length, droppedCount)} noun="event" />
      {/* Timeline body */}
      <div
        ref={stick.ref}
        onScroll={stick.onScroll}
        role="log"
        aria-live="off"
        aria-label="SSE events"
        className="relative flex-1 overflow-y-auto px-4 py-3"
        data-stream-rapid={rapidStream || undefined}
      >
        {/* 1px vertical rail at x=96 (relative to the inner padding box) */}
        <div
          aria-hidden="true"
          className="absolute top-3 bottom-3"
          style={{
            left: 'calc(1rem + 96px)',
            width: 1,
            background:
              'linear-gradient(180deg, transparent, var(--sp-line-strong) 8%, var(--sp-line-strong) 92%, transparent)',
          }}
        />

        {log.length === 0 ? (
          <div className="text-sp-dim italic py-12 text-center text-sp-12">
            No events yet. Press Stream to start.
          </div>
        ) : (
          <ul className="space-y-1.5 relative">
            {visible.map((entry) => {
              if (entry.kind === 'system') {
                return (
                  <li
                    key={entry.id}
                    className="grid items-start gap-3 text-sp-11 sp-stream-row"
                    style={{
                      gridTemplateColumns: '80px 24px 1fr',
                      contentVisibility: 'auto',
                      containIntrinsicSize: 'auto 32px',
                    }}
                  >
                    <span className="font-mono text-sp-dim text-right tabular-nums">
                      {formatClockTime(entry.timestamp)}
                    </span>
                    <span className="flex items-center justify-center pt-0.5">
                      <span
                        aria-hidden="true"
                        className="h-[9px] w-[9px] rounded-full"
                        style={{
                          background: 'var(--color-warning)',
                          boxShadow: '0 0 0 2px var(--sp-surface)',
                        }}
                      />
                    </span>
                    <span className="font-mono text-warning italic truncate">{entry.message}</span>
                  </li>
                );
              }
              const s = styleFor(entry.event);
              return (
                <li
                  key={entry.id}
                  className="grid items-start gap-3 sp-stream-row"
                  style={{
                    gridTemplateColumns: '80px 24px 1fr',
                    contentVisibility: 'auto',
                    containIntrinsicSize: 'auto 32px',
                  }}
                >
                  <span className="font-mono text-sp-dim text-sp-11 text-right tabular-nums pt-[3px]">
                    {formatClockTime(entry.timestamp)}
                  </span>
                  <span className="flex items-center justify-center pt-1.5">
                    <span
                      aria-hidden="true"
                      className="h-[9px] w-[9px] rounded-full"
                      style={{
                        background: s.color,
                        boxShadow: '0 0 0 2px var(--sp-surface)',
                      }}
                    />
                  </span>
                  <div className="min-w-0 flex items-center gap-2 flex-wrap">
                    <span
                      className={cn(
                        'inline-flex items-center h-5 px-2 rounded-sp-chip font-mono font-bold text-sp-9'
                      )}
                      style={{
                        color: s.color,
                        background: s.bg,
                        border: `1px solid ${s.border}`,
                      }}
                    >
                      {entry.event}
                    </span>
                    {entry.lastEventId && (
                      <span className="font-mono text-sp-9 text-sp-dim tabular-nums">
                        id={entry.lastEventId}
                      </span>
                    )}
                    <span
                      className="font-mono text-sp-11 text-sp-text truncate min-w-0 flex-1"
                      title={entry.data}
                    >
                      {entry.data}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <JumpToLatestPill visible={stick.showJump} onClick={stick.jumpToLatest} />
    </Floater>
  );
}

export default SseEventTimeline;
