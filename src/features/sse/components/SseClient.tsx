import { useEffect, useId, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStatusAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { StreamSplit } from '@/components/shared/StreamSplit';
import { useUnresolvedVariables } from '@/components/shared/UnresolvedVariablesChip';
import { Label } from '@/components/ui/label';
import { Floater } from '@/components/ui/spatial';
import { Switch } from '@/components/ui/switch';
import { AuthTab } from '@/features/auth/components/AuthTab';
import { SseCodeDialog } from '@/features/sse/components/SseCodeDialog';
import { cancelSseHistory, queueSseHistory } from '@/features/sse/lib/sseHistory';
import { sseExportName } from '@/features/sse/lib/sseLogExport';
import { sseManager } from '@/features/sse/lib/sseManager';
import { createSseStreamSummary, getSseSummaryView } from '@/features/sse/lib/streamSummary';
import { useSseStore } from '@/features/sse/store/useSseStore';
import { useCleartextCredentialsGuard } from '@/hooks/useCleartextCredentialsGuard';
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { expiringLogin } from '@/lib/shared/connectLogin';
import { createConnectScope, resolveSseConnect } from '@/lib/shared/connectSpec';
import { useActiveRequest, useActiveTabId } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';
import type { SseRequest } from '@/types';
import SseAssembledOutput from './SseAssembledOutput';
import SseEventTimeline from './SseEventTimeline';
import SseScriptsBar from './SseScriptsBar';
import SseStatsRow from './SseStatsRow';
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

/**
 * SSE view — Spatial Depth redesign.
 *
 * Layout:
 *   UrlBar
 *   StatsRow
 *   ┌────────────────────────────┐ ┌────────────────────┐
 *   │ Event timeline (flex: 1.4) │ │ Assembled output   │
 *   │                            │ │                    │
 *   └────────────────────────────┘ └────────────────────┘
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

  const [headersOpen, setHeadersOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const cleartextGuard = useCleartextCredentialsGuard();

  // History (S14, #904): queueSseHistory records one entry per user-started stream
  // when it ends, even if its tab is in the background by then.
  useConnectionStatusAnnouncements('Event stream', active?.status);

  const isConnected = active?.status === 'connected';
  const isConnecting = active?.status === 'connecting' || active?.status === 'reconnecting';
  const isStreaming = isConnected || isConnecting;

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

  const derived = useMemo(() => getSseSummaryView(summary), [summary]);
  // A filter restored from a saved request must stay selectable before any
  // matching event has arrived.
  const eventNames = useMemo(
    () =>
      eventNameFilter !== 'all' && !derived.eventNames.includes(eventNameFilter)
        ? [eventNameFilter, ...derived.eventNames]
        : derived.eventNames,
    [derived.eventNames, eventNameFilter]
  );

  const resumeId = useId();
  const autoReconnectId = useId();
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

  // Headers / auth / resume options; when open they get a resizable pane
  // above the log instead of pushing it down.
  // Keyed per tab: an open bulk edit or auth draft must not follow to another one.
  const configPanel = (
    <Floater key={activeTabId} radius="panel" className="h-full overflow-auto p-3">
      <KeyValueTable
        items={request.headers}
        onChange={(headers) => update({ headers })}
        itemLabel="header"
        addLabel="Add header"
        resolvesVariables="request"
        httpHeaders
      />
      <div className="pt-3 mt-3 border-t border-sp-line">
        <h3 className="sp-label mb-2">Query params</h3>
        <KeyValueTable
          items={request.params}
          onChange={(params) => update({ params })}
          itemLabel="param"
          addLabel="Add param"
          resolvesVariables="request"
        />
      </div>
      <div className="pt-3 mt-3 border-t border-sp-line">
        <h3 className="sp-label mb-2">Auth</h3>
        <AuthTab
          request={request}
          onChange={(auth) => update({ auth })}
          protocol="sse"
          ariaLabel="SSE authentication type"
          className="rounded-sp-card border border-sp-line"
        />
      </div>
      <div className="flex items-center gap-2 pt-3 mt-3 border-t border-sp-line">
        <Switch
          id={resumeId}
          checked={request.reconnectOnResume ?? true}
          onCheckedChange={(reconnectOnResume) => update({ reconnectOnResume })}
        />
        <Label htmlFor={resumeId} className="text-sp-11 text-sp-muted">
          Reconnect on resume (Last-Event-ID)
        </Label>
      </div>
      <div className="flex items-center gap-2 pt-2">
        <Switch
          id={autoReconnectId}
          checked={request.autoReconnect ?? true}
          onCheckedChange={(autoReconnect) => update({ autoReconnect })}
        />
        <Label htmlFor={autoReconnectId} className="text-sp-11 text-sp-muted">
          Auto-reconnect (honours server retry)
        </Label>
      </div>
    </Floater>
  );

  const logPanel = (
    <div className="flex min-h-0 flex-1 flex-col gap-pane h-full">
      <SseStatsRow
        status={active.status}
        events={derived.eventCount}
        bytes={derived.bytes}
        tokens={derived.tokenCount}
        lastEventId={active.lastEventId}
        avgGapMs={derived.avgGapMs}
        reconnects={active.reconnectAttempts}
      />

      <div className="flex-1 min-h-0 grid gap-pane grid-cols-[1.4fr_1fr] max-sm:grid-cols-1 max-sm:auto-rows-[minmax(260px,1fr)] max-sm:overflow-y-auto short:auto-rows-[minmax(260px,1fr)] short:overflow-y-auto">
        <SseEventTimeline
          log={filtered}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          eventNameFilter={eventNameFilter}
          onEventNameFilterChange={(v) =>
            update(v === 'all' ? { eventFilter: undefined } : { eventFilter: [v] })
          }
          eventNames={eventNames}
          onClearLog={() => clearLog(active.id)}
          exportName={sseExportName(request.url)}
          droppedCount={active.droppedCount}
        />
        <div className="flex flex-col gap-pane min-h-0 max-sm:min-h-[420px] short:min-h-[420px]">
          <SseAssembledOutput
            text={derived.assembledText}
            progress={derived.progress}
            phases={derived.phases}
            isStreaming={isStreaming}
          />
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col h-full gap-pane overflow-hidden bg-transparent px-pane pb-pane pt-1">
      <cleartextGuard.Dialog />
      <div className="shrink-0">
        <SseUrlBar
          url={request.url}
          onUrlChange={(url) => update({ url })}
          isStreaming={isConnected}
          isConnecting={isConnecting}
          onStream={() => void handleConnect()}
          onStop={handleDisconnect}
          optionCount={countSseOptions(request)}
          headersOpen={headersOpen}
          onToggleHeaders={() => setHeadersOpen((s) => !s)}
          onCode={() => setCodeOpen(true)}
          unresolvedVariables={unresolvedVariables}
        />
      </div>
      <SseCodeDialog open={codeOpen} onOpenChange={setCodeOpen} request={request} />

      {headersOpen ? (
        <StreamSplit
          config={<div className="h-full pb-1">{configPanel}</div>}
          log={<div className="h-full pt-1">{logPanel}</div>}
        />
      ) : (
        logPanel
      )}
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
