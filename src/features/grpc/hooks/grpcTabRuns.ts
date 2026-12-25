import { createTabState } from '@/hooks/tabState';
import type { BuilderStreamControl } from '../components/runBuilderStream';

interface TabRun {
  /** The tab's latest send. It owns the tab's log, response and loading state. */
  runId: number;
  /** Controls of the stream that send opened, while it is open. */
  control: BuilderStreamControl | null;
}

const NO_RUN: TabRun = { runId: 0, control: null };
const runs = createTabState<TabRun>(NO_RUN);
let lastRunId = 0;
/** Unary runs the user cancelled; their retry loop checks it between attempts. */
const cancelled = new Set<number>();

/**
 * The sends of the gRPC builder, kept per tab outside the component: the builder
 * is unmounted while a tab of another protocol is shown, and a stream goes on
 * there as those of the other protocols do. Closing the tab ends it
 * (`useRequestRunner` aborts the tab's run).
 */
export const grpcTabRuns = {
  use: (activeTabId: string | undefined) => runs.use(activeTabId).value.control,
  /** Number a new send; from here on, late callbacks of the tab's earlier ones are stale. */
  begin(tabId: string): number {
    const runId = ++lastRunId;
    runs.setFor(tabId, { runId, control: null });
    return runId;
  },
  isCurrent: (tabId: string, runId: number) => runs.get(tabId).runId === runId,
  /** Set the controls of send `runId`, or clear them; a stale send changes nothing. */
  setControl: (tabId: string, runId: number, control: BuilderStreamControl | null) =>
    runs.setFor(tabId, (run) => (run.runId === runId ? { runId, control } : run)),
  /** Stop the tab's stream, if one is open. Otherwise its unary retries stop: false. */
  cancel(tabId: string): boolean {
    const { runId, control } = runs.get(tabId);
    if (!control) {
      cancelled.add(runId);
      return false;
    }
    control.cancelStream();
    runs.setFor(tabId, { runId, control: null });
    return true;
  },
  isCancelled: (runId: number) => cancelled.has(runId),
  settle: (runId: number) => void cancelled.delete(runId),
};
