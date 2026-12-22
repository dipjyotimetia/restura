import { grpcStatusToHttpStatus } from '@shared/protocol/grpc-status';
import { Radio } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { JsonBodyView } from '@/components/shared/JsonBodyView';
import { ResponseEmptyState } from '@/components/shared/ResponseEmptyState';
import { ResponseHeadersPanel } from '@/components/shared/ResponseHeadersPanel';
import type { SubTab } from '@/components/ui/spatial';
import { Floater, Stat, StatusPill, SubTabBar, SubTabPanel } from '@/components/ui/spatial';
import { TooltipProvider } from '@/components/ui/tooltip';
import { formatBytes, formatTime } from '@/lib/shared/utils';
import { useActiveResponse } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';
import { type GrpcResponse, type GrpcStatusCode, GrpcStatusCodeName } from '@/types';
import { useGrpcViolationFocus } from '../lib/grpcViolationFocus';
import { GrpcStatusDetailsView } from './GrpcStatusDetailsView';

/**
 * The result as one text: a streamed response's frames as a JSON array (the
 * index is the frame number), otherwise the unary body.
 */
export function grpcResultText(response: Pick<GrpcResponse, 'body' | 'messages'>): string {
  if (response.messages && response.messages.length > 0) {
    return `[${response.messages.map((m) => m || 'null').join(',')}]`;
  }
  return response.body;
}

type GrpcResponseTab = 'body' | 'metadata' | 'trailers' | 'details';

/**
 * Spatial Depth response panel for gRPC. Mirrors the HTTP ResponseViewer's
 * anatomy — status row (pill + time/size stats), SubTabBar (Body | Trailers),
 * tab panels — so switching protocols doesn't reshuffle the response side.
 */
export function GrpcResponsePanel() {
  // Self-sufficient peer of ResponseViewer: read the active response from the
  // store and narrow it to the gRPC shape here, so the route stays protocol-
  // agnostic. The slot type is the generic ApiResponse union.
  const activeResponse = useActiveResponse();
  const isLoading = useRequestStore((s) => s.isLoading);
  const activeTabId = useRequestStore((s) => s.activeTabId);
  const activeTabName = useRequestStore((s) => s.getActiveTab()?.request.name);
  const [activeTab, setActiveTab] = useState<GrpcResponseTab>('body');
  const focusViolation = useGrpcViolationFocus((s) => s.focus);
  const response =
    activeResponse && 'grpcStatus' in activeResponse ? (activeResponse as GrpcResponse) : null;

  const resultText = useMemo(() => (response ? grpcResultText(response) : ''), [response]);
  const metadataEntries = useMemo(() => Object.entries(response?.headers ?? {}), [response]);

  if (isLoading && !response) {
    return (
      <Floater
        radius="panel"
        elevation="float-lg"
        className="h-full flex items-center justify-center relative z-20"
      >
        <p className="text-sp-12 text-sp-muted font-mono animate-pulse">Waiting for response…</p>
      </Floater>
    );
  }

  if (!response) {
    return (
      <ResponseEmptyState
        icon={<Radio className="h-4 w-4 text-sp-muted" />}
        message="Invoke a method to see the response"
      />
    );
  }

  const trailers = response.trailers ?? {};
  // `grpcStatus` is optional on GrpcResponse itself, so the null checks stay.
  const grpcStatus: GrpcStatusCode | undefined = response.grpcStatus;
  const grpcStatusName =
    grpcStatus != null ? `${grpcStatus} (${GrpcStatusCodeName[grpcStatus] ?? '?'})` : '—';
  const isOk = grpcStatus === 0;
  // StatusPill maps numeric ranges; map the gRPC code onto its HTTP-status
  // equivalent (OK→200, NOT_FOUND→404, …) so the pill colors match the HTTP
  // convention used elsewhere.
  const pillStatus = grpcStatus == null ? 0 : grpcStatusToHttpStatus(grpcStatus);
  const pillText =
    grpcStatus == null ? '—' : isOk ? 'OK' : (GrpcStatusCodeName[grpcStatus] ?? 'ERR');

  const dropped = response.droppedMessages ?? 0;
  const frameCount = (response.messages?.length ?? (response.body ? 1 : 0)) + dropped;
  // Try to read a content-encoding/grpc-encoding trailer for compression.
  const compression = trailers['grpc-encoding'] ?? trailers['content-encoding'] ?? 'identity';
  const extraTrailers = Object.entries(trailers).filter(
    ([k]) => k !== 'grpc-status' && k !== 'grpc-message'
  );

  const statusDetails = response.statusDetails ?? [];
  // A stale 'details' selection falls back to the body once a response without
  // details (e.g. a later OK call) replaces it.
  const shownTab: GrpcResponseTab =
    activeTab === 'details' && statusDetails.length === 0 ? 'body' : activeTab;

  const tabs: ReadonlyArray<SubTab<GrpcResponseTab>> = [
    { value: 'body', label: 'Body', badge: 'JSON', badgeOptional: true },
    // Leading metadata (response headers), as returned by both backends —
    // named like the HTTP viewer's tab, and unlike the request's Metadata tab.
    { value: 'metadata', label: 'Headers', count: metadataEntries.length },
    // grpc-status + grpc-message rows always render, hence the +2.
    { value: 'trailers', label: 'Trailers', count: extraTrailers.length + 2 },
    // Rich google.rpc.Status details (#883) — only when the error carried some.
    ...(statusDetails.length > 0
      ? [{ value: 'details' as const, label: 'Error details', count: statusDetails.length }]
      : []),
  ];

  return (
    <Floater
      radius="panel"
      elevation="float-lg"
      className="@container flex flex-col overflow-hidden h-full relative z-20"
    >
      {/* Status row — same anatomy as the HTTP viewer's. */}
      <div className="flex flex-wrap items-center min-h-9 gap-x-3 gap-y-1 px-2 py-1 border-b border-sp-line">
        <StatusPill status={pillStatus} text={pillText} />
        <Stat inline label="Time" value={formatTime(response.time)} />
        <Stat inline label="Size" value={formatBytes(response.size)} />
        <Stat inline label="Frames" value={String(frameCount)} />
        {dropped > 0 && (
          <span role="status" className="text-sp-11 text-sp-dim">
            {dropped.toLocaleString()} {dropped === 1 ? 'message' : 'messages'} dropped
          </span>
        )}
        <Stat inline label="Compr" value={compression} />
      </div>

      <SubTabBar tabs={tabs} value={shownTab} onChange={setActiveTab} />

      <div className="flex-1 min-h-0 overflow-hidden" style={{ background: 'var(--sp-code)' }}>
        <SubTabPanel
          tabKey={shownTab}
          className={shownTab === 'body' ? 'h-full' : 'h-full overflow-auto'}
        >
          {shownTab === 'details' ? (
            <GrpcStatusDetailsView
              details={statusDetails}
              onJumpToViolation={
                activeTabId ? (index) => focusViolation(activeTabId, index) : undefined
              }
            />
          ) : shownTab === 'body' ? (
            resultText ? (
              <JsonBodyView
                text={resultText}
                downloadName={`${activeTabName ?? 'grpc'}-response`}
                editorPath={activeTabId ? `tab-${activeTabId}-grpc-response` : undefined}
              />
            ) : (
              <p className="px-3 py-3 font-mono text-sp-12-5 text-sp-dim">(empty body)</p>
            )
          ) : shownTab === 'metadata' ? (
            // The headers panel's copy button carries a tooltip.
            <TooltipProvider delayDuration={300}>
              <ResponseHeadersPanel entries={metadataEntries} />
            </TooltipProvider>
          ) : (
            <div
              className="grid font-mono text-sp-11-5 px-3 py-3"
              style={{
                gridTemplateColumns: 'auto 1fr',
                columnGap: 14,
                rowGap: 4,
              }}
            >
              <span className="text-sp-muted">grpc-status</span>
              <span
                style={{
                  color: isOk
                    ? 'var(--color-success)'
                    : grpcStatus != null
                      ? 'var(--color-danger)'
                      : 'var(--sp-text)',
                }}
              >
                {grpcStatusName}
              </span>
              <span className="text-sp-muted">grpc-message</span>
              <span className="text-sp-text truncate">
                {response.grpcStatusText && response.grpcStatusText.length > 0
                  ? response.grpcStatusText
                  : '—'}
              </span>
              {extraTrailers.slice(0, 6).map(([k, v]) => (
                <Fragment key={k}>
                  <span className="text-sp-muted">{k}</span>
                  <span className="text-sp-text truncate">{v}</span>
                </Fragment>
              ))}
              {extraTrailers.length === 0 && (
                <Fragment>
                  <span className="text-sp-muted">content-type</span>
                  <span className="text-sp-text">application/grpc</span>
                </Fragment>
              )}
            </div>
          )}
        </SubTabPanel>
      </div>
    </Floater>
  );
}

export default GrpcResponsePanel;
