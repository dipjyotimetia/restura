import { RequestChip } from '@/components/ui/spatial';
import { useActiveTabField } from '@/store/selectors';

/** Minimal view of the active tab this pill reads. */
interface TabShape {
  modeOverride?: string;
  request?: { type?: string; method?: string; url?: string };
  response?: { status?: number } | null;
}

/**
 * The tab's protocol is `modeOverride` (WS / Socket.IO / Kafka / GraphQL
 * placeholder tabs) falling back to the request's `type` (HTTP / gRPC / SSE /
 * MCP). Null when no tab is active.
 */
const modeOf = (tab: TabShape | null) =>
  tab ? (tab.modeOverride ?? tab.request?.type ?? 'http') : null;
const methodOf = (tab: TabShape | null) => tab?.request?.method;
const urlOf = (tab: TabShape | null) => tab?.request?.url;
const statusOf = (tab: TabShape | null) => tab?.response?.status;

/**
 * What the assistant reads: the active tab's method or protocol, URL, and last
 * response status.
 *
 * Each selector returns a primitive, so the pill re-renders only when one of
 * them changes, not on every request-store mutation (the store churns on every
 * keystroke in the body and header editors).
 */
export function ContextPill() {
  const mode = useActiveTabField(modeOf);
  const method = useActiveTabField(methodOf);
  const url = useActiveTabField(urlOf);
  const status = useActiveTabField(statusOf);

  return (
    <div className="mx-3 mt-2 flex h-6 shrink-0 items-center gap-2 rounded-sp-chip bg-sp-surface-lo px-2 text-sp-11 text-sp-muted">
      {mode === null ? (
        'No active tab'
      ) : (
        <>
          <RequestChip type={mode} method={method} fallback="HTTP" />
          <span className="min-w-0 flex-1 truncate">{url || 'No URL'}</span>
          {status ? <span className="font-mono">{status}</span> : null}
        </>
      )}
    </div>
  );
}
