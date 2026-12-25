import { validateToolOutput } from '@shared/protocol/mcp-output-schema';
import { classifyMcpOutcome, type McpOutcomeKind } from '@shared/protocol/mcp-result';
import { useEffect, useRef, useState } from 'react';
import { JsonBodyView } from '@/components/shared/JsonBodyView';
import { useShowResponsePane } from '@/components/shared/PaneSwitch';
import { ResponseEmptyState } from '@/components/shared/ResponseEmptyState';
import { ShowMore } from '@/components/shared/ShowMore';
import { Floater, Segmented, Stat } from '@/components/ui/spatial';
import { useMcpConnectionForTab } from '@/features/mcp/hooks/useMcpTabConnection';
import type { McpInvocationLog } from '@/features/mcp/store/useMcpStore';
import { cn, formatBytes, formatTime } from '@/lib/shared/utils';
import { useActiveTabId } from '@/store/selectors';

/** A result that worked needs no badge. */
const FAILURE_LABEL: Record<McpOutcomeKind, string | null> = {
  ok: null,
  'tool-error': 'Tool error',
  'protocol-error': 'Protocol error',
};

function structuredContentOf(result: unknown): unknown {
  return typeof result === 'object' && result !== null
    ? (result as { structuredContent?: unknown }).structuredContent
    : undefined;
}

function McpResult({ entry }: { entry: McpInvocationLog }) {
  const isCancelled = entry.cancelled === true;
  const kind = classifyMcpOutcome(entry);
  const failure = isCancelled ? 'Cancelled' : FAILURE_LABEL[kind];
  const structured = structuredContentOf(entry.result);
  const [view, setView] = useState<'result' | 'structured'>('result');
  const validation =
    entry.outputSchema && kind === 'ok'
      ? validateToolOutput(entry.outputSchema, entry.result)
      : ({ status: 'no-schema' } as const);
  const showStructured = view === 'structured' && structured !== undefined;
  const payload: unknown = isCancelled
    ? { cancelled: true, reason: entry.error }
    : showStructured
      ? structured
      : entry.error !== undefined
        ? {
            error: entry.error,
            ...(entry.jsonRpcError ? { jsonRpcError: entry.jsonRpcError } : {}),
          }
        : entry.result;
  const json = JSON.stringify(payload, null, 2);
  const bytes = new TextEncoder().encode(json).length;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1">
        {failure && (
          <span
            className={cn(
              'inline-flex h-5 items-center rounded-sp-chip px-1.5 text-sp-11 font-medium',
              isCancelled ? 'bg-warning/15 text-warning' : 'bg-danger/15 text-danger'
            )}
          >
            {failure}
          </span>
        )}
        <Stat inline label="Time" value={formatTime(entry.durationMs)} />
        <Stat inline label="Size" value={formatBytes(bytes)} />
        {structured !== undefined && (
          <Segmented<'result' | 'structured'>
            size="sm"
            className="ml-auto"
            options={[
              { value: 'result', label: 'Full result' },
              { value: 'structured', label: 'Structured content' },
            ]}
            value={view}
            onChange={setView}
            ariaLabel="Result view"
          />
        )}
      </div>
      {entry.warning && (
        <div
          role="status"
          data-testid="mcp-call-warning"
          className="shrink-0 bg-warning/10 px-3 py-1.5 text-sp-12 text-sp-text"
        >
          {entry.warning}
        </div>
      )}
      {(validation.status === 'invalid' || validation.status === 'missing') && (
        <div
          role="alert"
          data-testid="mcp-output-schema-issues"
          className="shrink-0 bg-warning/10 px-3 py-1.5 text-sp-12 text-sp-text"
        >
          <p className="font-medium">
            The structured content does not match the tool&apos;s output schema
          </p>
          <ul className="list-disc pl-4 font-mono text-sp-11">
            <ShowMore items={validation.issues} limit={5}>
              {(issue) => (
                <li key={`${issue.path}:${issue.message}`}>
                  {issue.path}: {issue.message}
                </li>
              )}
            </ShowMore>
          </ul>
        </div>
      )}
      {validation.status === 'skipped' && (
        <div
          data-testid="mcp-output-schema-skipped"
          className="shrink-0 px-3 py-1.5 text-sp-12 text-sp-muted"
        >
          The tool&apos;s output schema is too complex to check.
        </div>
      )}
      <div className="flex-1 min-h-0 bg-sp-code">
        <JsonBodyView
          text={json}
          downloadName={`mcp-${entry.method.replace(/\//g, '-')}-result`}
          editorPath={`mcp-result-${entry.id}`}
        />
      </div>
    </div>
  );
}

/**
 * Result panel for the MCP workspace — the resizable sibling of
 * McpRequestBuilder (route-level ResizableLayout), mirroring how ResponseViewer
 * pairs with the HTTP builder. Self-sufficient: reads the latest invocation
 * from the log of the active tab's MCP connection.
 */
export default function McpResultPanel() {
  const active = useMcpConnectionForTab(useActiveTabId());
  const entry = active && active.log.length > 0 ? (active.log[0] ?? null) : null;

  // A new result comes forward on a phone; showing another connection's doesn't.
  const showResponse = useShowResponsePane();
  const seen = useRef({ connection: active?.id, entry: entry?.id });
  useEffect(() => {
    const last = seen.current;
    seen.current = { connection: active?.id, entry: entry?.id };
    if (entry && active?.id === last.connection && entry.id !== last.entry) showResponse();
  });

  if (!entry) {
    return <ResponseEmptyState message="Call a tool to see the result" />;
  }

  return (
    <Floater
      radius="panel"
      elevation="float-lg"
      className="flex flex-col overflow-hidden h-full min-h-0"
    >
      <McpResult key={entry.id} entry={entry} />
    </Floater>
  );
}
