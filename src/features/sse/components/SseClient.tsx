import { reformatJsonLossless } from '@shared/text/lossless-json';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStatusAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { LogDetail, LogPayload, PHONE_ONLY } from '@/components/shared/messageLog/LogParts';
import {
  OptionSection,
  OptionsPane,
  OptionToggle,
  StreamPanes,
  StreamSplit,
} from '@/components/shared/StreamSplit';
import { useUnresolvedVariables } from '@/components/shared/UnresolvedVariablesChip';
import { Floater } from '@/components/ui/spatial';
import { AuthTab } from '@/features/auth/components/AuthTab';
import { SseCodeDialog } from '@/features/sse/components/SseCodeDialog';
import { cancelSseHistory, queueSseHistory } from '@/features/sse/lib/sseHistory';
import { sseExportName } from '@/features/sse/lib/sseLogExport';
import { sseManager } from '@/features/sse/lib/sseManager';
import { createSseStreamSummary } from '@/features/sse/lib/streamSummary';
import { type SseLogEntry, useSseStore } from '@/features/sse/store/useSseStore';
import { useCleartextCredentialsGuard } from '@/hooks/useCleartextCredentialsGuard';
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { expiringLogin } from '@/lib/shared/connectLogin';
import { createConnectScope, resolveSseConnect } from '@/lib/shared/connectSpec';
import { formatClockTime } from '@/lib/shared/console-format';
import { useActiveRequest, useActiveTabId } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';
import type { SseRequest } from '@/types';
import SseCombinedText from './SseCombinedText';
import SseEventLog from './SseEventLog';
import SseScriptsBar from './SseScriptsBar';
import SseUrlBar from './SseUrlBar';

const EMPTY_SUMMARY = createSseStreamSummary();

/** What the Options panel holds that differs from a fresh request (headers, params, auth, reconnect). */
export function countSseOptions(request: SseRequest): number {
  const keyed = (rows: SseRequest['headers']) =>
    rows.filter((r) => r.enabled !== false && r.key.trim()).length;
  return (
    keyed(request.headers) +
    keyed(request.params) +
    (request.auth.type !== 'none' ? 1 : 0) +
    (request.reconnectOnResume === false ? 1 : 0) +
    (request.autoReconnect === false ? 1 : 0)
  );
}

function prettyData(data: string): string {
  try {
    return reformatJsonLossless(data, 2);
  } catch {
    return data;
  }
}

/** One event in full: the log cuts its data to a line. */
function SseEventDetail({ entry, onClose }: { entry: SseLogEntry; onClose: () => void }) {
  const isEvent = entry.kind === 'event';
  const text = isEvent ? prettyData(entry.data) : entry.message;
  return (
    <LogDetail
      label="Selected event"
      onClose={onClose}
      copyText={text}
      meta={
        <>
          {isEvent && (
            <span className="min-w-0 truncate font-mono text-sp-text">{entry.event}</span>
          )}
          <span className={PHONE_ONLY}>{formatClockTime(entry.timestamp)}</span>
          {isEvent && entry.lastEventId && (
            <span className="min-w-0 truncate">
              ID <span className="font-mono">{entry.lastEventId}</span>
            </span>
          )}
        </>
      }
    >
      <LogPayload>{text}</LogPayload>
    </LogDetail>
  );
}

/**
 * SSE view: target bar, the shared stream log, the scripts bar. Beside the log
 * sits the selected event or, for a stream that sends text piece by piece, the
 * combined text.
 *
 * Request config (url, headers, params, auth, event filter, reconnect on
 * resume) lives on the active tab's `SseRequest` and is edited through
 * `useRequestStore.updateRequest` — exactly like the HTTP/gRPC builders — so
 * Save to Collection persists what the user configured and opening a saved
 * item hydrates the builder. `useSseStore` + `sseManager` keep only the
 * runtime stream state (status, log, Last-Event-ID).
 */
export default function SseClient() {
  const activeTabId = useActiveTabId();
  const activeConnectionId = useSseStore((s) =>
    activeTabId ? (s.connectionByTabId[activeTabId] ?? null) : null
  );
  const active = useSseStore((s) =>
    activeConnectionId ? (s.connections[activeConnectionId] ?? null) : null
  );
  const summary = useSseStore((s) =>
    activeConnectionId ? (s.summaries[activeConnectionId] ?? EMPTY_SUMMARY) : EMPTY_SUMMARY
  );
  const { ensureConnectionForTab, clearLog, setSearchQuery, searchQuery, getFilteredLog } =
    useSseStore(
      useShallow((s) => ({
        ensureConnectionForTab: s.ensureConnectionForTab,
        clearLog: s.clearLog,
        setSearchQuery: s.setSearchQuery,
        searchQuery: s.searchQuery,
        getFilteredLog: s.getFilteredLog,
      }))
    );
  const request = useActiveRequest('sse');
  const updateRequest = useRequestStore((s) => s.updateRequest);
  const update = (patch: Partial<SseRequest>) => updateRequest(patch);
  const eventNameFilter = request?.eventFilter?.[0] ?? 'all';

  // Each SSE tab owns its own stream connection (created on first view).
  useEffect(() => {
    if (activeTabId) ensureConnectionForTab(activeTabId);
  }, [activeTabId, ensureConnectionForTab]);

  // `getFilteredLog` reads the search query from the store, so the query must
  // be a dependency or typing in the search box would not re-filter.
  const filtered = useMemo(
    () => (active ? getFilteredLog(active.id, eventNameFilter, searchQuery) : []),
    [active, getFilteredLog, eventNameFilter, searchQuery]
  );

  // Streams keep running while their tab is in the background; closing the
  // tab stops them (sseProtocol.connectionLifecycle).

  const [optionsOpen, setOptionsOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedFor, setSelectedFor] = useState(activeConnectionId);
  if (selectedFor !== activeConnectionId) {
    setSelectedFor(activeConnectionId);
    setSelectedId(null);
  }
  const [codeOpen, setCodeOpen] = useState(false);
  const cleartextGuard = useCleartextCredentialsGuard();

  // History (S14, #904): queueSseHistory records one entry per user-started stream
  // when it ends, even if its tab is in the background by then.
  useConnectionStatusAnnouncements('Event stream', active?.status);

  const isStreaming = active !== null && active.status !== 'disconnected';

  /** The connect spec once it resolves and any cleartext prompt is accepted. */
  const confirmedSpec = async () => {
    if (!active || !request) return null;
    // Pinned now: another tab may be active once a token refresh is done.
    const scope = createConnectScope();
    const refreshLogin = expiringLogin({ requestId: request.id, auth: request.auth }, scope);
    const refused = refreshLogin && (await refreshLogin());
    const spec = refused ?? resolveSseConnect(request, scope);
    if (!spec.ok) {
      useSseStore.getState().appendSystem(active.id, `Connection failed: ${spec.error}`);
      return null;
    }
    // http:// would carry the auth header / token in cleartext (#898), as for WS/SIO.
    if (
      cleartextGuard.needsConfirm(spec.url, {
        url: spec.url,
        headers: spec.headers,
        // Inherited auth counts too: its header or query key may have any name.
        force: spec.credentialed,
      }) &&
      !(await cleartextGuard.confirm())
    ) {
      return null;
    }
    return { ...spec, scope };
  };

  const handleConnect = async () => {
    const spec = await confirmedSpec();
    if (!active || !request || !spec) return;

    queueSseHistory(active.id, request, spec.url);
    sseManager.connect(active.id, spec.url, spec.headers, {
      displayUrl: spec.displayUrl,
      reconnectOnResume: request.reconnectOnResume ?? true,
      autoReconnect: request.autoReconnect ?? true,
      ...(spec.stripOnOriginChange.length > 0
        ? { stripOnOriginChange: spec.stripOnOriginChange }
        : {}),
      renew: async () => {
        const refreshLogin = expiringLogin(
          { requestId: request.id, auth: request.auth },
          spec.scope
        );
        if (!refreshLogin || (await refreshLogin())) return undefined;
        const next = resolveSseConnect(request, spec.scope);
        return next.ok ? { url: next.url, headers: next.headers } : undefined;
      },
    });
  };

  const handleDisconnect = () => {
    if (!active) return;
    cancelSseHistory(active.id);
    sseManager.disconnect(active.id);
  };

  // A filter restored from a saved request must stay selectable before any
  // matching event has arrived.
  const eventNames = useMemo(
    () =>
      eventNameFilter !== 'all' && !summary.eventNames.includes(eventNameFilter)
        ? [eventNameFilter, ...summary.eventNames]
        : summary.eventNames,
    [summary.eventNames, eventNameFilter]
  );

  const unresolvedVariables = useUnresolvedVariables(
    request
      ? [
          request.url,
          ...[...request.headers, ...request.params]
            .filter((r) => r.enabled !== false)
            .flatMap((r) => [r.key, r.value]),
        ]
      : []
  );

  const sendShortcut = useSendShortcut();
  if (!active || !request) return null;

  sendShortcut.current = !isStreaming && request.url.trim() ? handleConnect : null;

  const selected = active.log.find((entry) => entry.id === selectedId) ?? null;

  // Keyed per tab: an open bulk edit or auth draft must not follow to another one.
  const options = (
    <OptionsPane key={activeTabId}>
      <OptionSection title="Headers">
        <KeyValueTable
          items={request.headers}
          onChange={(headers) => update({ headers })}
          itemLabel="header"
          addLabel="Add header"
          resolvesVariables="request"
          httpHeaders
        />
      </OptionSection>
      <OptionSection title="Query params">
        <KeyValueTable
          items={request.params}
          onChange={(params) => update({ params })}
          itemLabel="param"
          addLabel="Add param"
          resolvesVariables="request"
        />
      </OptionSection>
      <OptionSection title="Auth">
        <AuthTab
          request={request}
          onChange={(auth) => update({ auth })}
          protocol="sse"
          ariaLabel="SSE authentication type"
        />
      </OptionSection>
      <div>
        <OptionToggle
          label="Auto-reconnect"
          checked={request.autoReconnect ?? true}
          onChange={(autoReconnect) => update({ autoReconnect })}
        />
        <OptionToggle
          label="Resume after the last event ID"
          help="A reconnect sends the last ID it saw in the Last-Event-ID header, so the server can send only what was missed."
          checked={request.reconnectOnResume ?? true}
          onChange={(reconnectOnResume) => update({ reconnectOnResume })}
        >
          {active.lastEventId && (
            <span className="min-w-0 truncate font-mono text-sp-muted">{active.lastEventId}</span>
          )}
        </OptionToggle>
      </div>
    </OptionsPane>
  );

  const log = (
    <SseEventLog
      log={filtered}
      total={active.log.length}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      eventNameFilter={eventNameFilter}
      onEventNameFilterChange={(v) =>
        update(v === 'all' ? { eventFilter: undefined } : { eventFilter: [v] })
      }
      eventNames={eventNames}
      onClearLog={() => clearLog(active.id)}
      selectedId={selectedId}
      onSelect={setSelectedId}
      exportName={sseExportName(request.url)}
      droppedCount={active.droppedCount}
    />
  );

  return (
    <div className="flex h-full flex-col gap-pane overflow-hidden bg-transparent px-pane pb-pane pt-1 short:overflow-y-auto">
      <cleartextGuard.Dialog />
      <SseUrlBar
        url={request.url}
        onUrlChange={(url) => update({ url })}
        status={active.status}
        reconnectAttempts={active.reconnectAttempts}
        onConnect={() => void handleConnect()}
        onDisconnect={handleDisconnect}
        optionCount={countSseOptions(request)}
        optionsOpen={optionsOpen}
        onToggleOptions={() => setOptionsOpen((open) => !open)}
        onCode={() => setCodeOpen(true)}
        unresolvedVariables={unresolvedVariables}
      />
      <SseCodeDialog open={codeOpen} onOpenChange={setCodeOpen} request={request} />

      <StreamSplit
        config={optionsOpen && options}
        log={
          <StreamPanes
            log={log}
            detail={
              selected ? (
                <SseEventDetail entry={selected} onClose={() => setSelectedId(null)} />
              ) : (
                summary.combinedText && <SseCombinedText text={summary.combinedText} />
              )
            }
          />
        }
      />
      <Floater radius="panel" className="shrink-0 overflow-hidden [&>div]:border-t-0">
        <SseScriptsBar
          request={request}
          onChange={update}
          beforeRun={async () => (await confirmedSpec()) !== null}
        />
      </Floater>
    </div>
  );
}
