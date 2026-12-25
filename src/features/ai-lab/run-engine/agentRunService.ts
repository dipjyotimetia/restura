import {
  type AgentBundle,
  type AgentSuite,
  type AgentSuiteReport,
  type ApprovalRequest,
  projectTraceForTelemetry,
} from '@shared/agent-lab';
import { create } from 'zustand';
import { runDesktopAgentBundle, runDesktopAgentSuite } from '../lib/agentRuntime';
import { useAiLabStore } from '../store/useAiLabStore';
import type { AiLabProviderConfig } from '../types';
import { type AiLabReportEnvelope, createAgentSuiteReportEnvelope } from './reportEnvelope';
import {
  type AiLabReportRepository,
  resetAiLabReportRepositoryForTests,
  setAiLabReportRepositoryForTests,
} from './reportRepository';
import {
  AgentReportTooLargeError,
  sanitizeAgentSuiteReportForExport,
  sanitizeAgentSuiteReportForPersistence,
} from './reportSanitizer';
import { isRunCancelledWithResult, RunEngine } from './runEngine';

type AgentEnvelope = Extract<AiLabReportEnvelope, { kind: 'agent-suite' }>;
type Approval = NonNullable<
  NonNullable<Parameters<typeof runDesktopAgentSuite>[2]>['requestApproval']
>;

interface AgentRunLiveState {
  running: boolean;
  status: string;
  progress: number;
  activeJobId: string | null;
  completedReport: AgentEnvelope | null;
  persistenceError: string | null;
  persistedReportId: string | null;
  navigationReportId: string | null;
  telemetryStatus: string | null;
  /** Tool call waiting for the user's approval (head of the module queue). */
  pendingApproval: ApprovalRequest | null;
}

const RUN_STATUS_LABEL: Record<AgentSuiteReport['status'], string> = {
  passed: 'Passed',
  failed: 'Failed',
  error: 'Error',
  cancelled: 'Stopped',
};

const initialState: AgentRunLiveState = {
  running: false,
  status: 'Ready',
  progress: 0,
  activeJobId: null,
  completedReport: null,
  persistenceError: null,
  persistedReportId: null,
  navigationReportId: null,
  telemetryStatus: null,
  pendingApproval: null,
};

export const useAgentRunLiveStore = create<AgentRunLiveState>()(() => initialState);
const engine = new RunEngine<AgentSuiteReport>();
let ownerSequence = 0;
let currentOwner: number | null = null;
const mountedOwners = new Set<number>();

// Tool approvals live here, beside the run, not in the workbench component: the
// run outlives a tab switch, and a request written to an unmounted component's
// state would be lost (the run then waits until its wall-time limit). One
// prompt at a time; pending ones are denied when the run stops or finishes.
type ApprovalDecision = 'approved' | 'denied';
interface QueuedApproval {
  request: ApprovalRequest;
  resolve: (decision: ApprovalDecision) => void;
}
let approvalQueue: QueuedApproval[] = [];

function showNextApproval(): void {
  useAgentRunLiveStore.setState({ pendingApproval: approvalQueue[0]?.request ?? null });
}

/** Queue a tool approval for the user; resolves when they answer or the run ends. */
export function requestAgentApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
  return new Promise<ApprovalDecision>((resolve) => {
    approvalQueue.push({ request, resolve });
    if (approvalQueue.length === 1) showNextApproval();
  });
}

/** Answer the approval currently shown. */
export function resolveAgentApproval(decision: ApprovalDecision): void {
  const head = approvalQueue.shift();
  head?.resolve(decision);
  showNextApproval();
}

function denyQueuedAgentApprovals(): void {
  const queued = approvalQueue;
  approvalQueue = [];
  for (const entry of queued) entry.resolve('denied');
  useAgentRunLiveStore.setState({ pendingApproval: null });
}

export function registerAgentRunOwner(): () => void {
  const owner = ++ownerSequence;
  mountedOwners.add(owner);
  currentOwner = owner;
  return () => {
    mountedOwners.delete(owner);
    if (currentOwner === owner) currentOwner = null;
  };
}

export function setAgentRunRepositoryForTests(next: AiLabReportRepository): void {
  setAiLabReportRepositoryForTests(next);
}

export function resetAgentRunServiceForTests(): void {
  const active = useAgentRunLiveStore.getState().activeJobId;
  if (active) engine.cancel(active);
  resetAiLabReportRepositoryForTests();
  denyQueuedAgentApprovals();
  mountedOwners.clear();
  currentOwner = null;
  useAgentRunLiveStore.setState(initialState);
}

export function startAgentRun(
  input: AgentSuite | AgentBundle,
  providers: Record<string, AiLabProviderConfig>,
  requestApproval: Approval = requestAgentApproval
): boolean {
  const suite = 'suite' in input ? input.suite : input;
  const live = useAgentRunLiveStore.getState();
  if (
    live.running ||
    (live.completedReport !== null && live.completedReport.id !== live.persistedReportId)
  )
    return false;
  const sendUnredactedToCloud = useAiLabStore.getState().agentUnredactedSuites?.[suite.id] === true;
  const started = engine.start(
    'agent-suite',
    (context) =>
      'suite' in input
        ? runDesktopAgentBundle(input, providers, {
            signal: context.signal,
            reportProgress: (progress: number) => {
              context.reportProgress(progress);
              if (useAgentRunLiveStore.getState().activeJobId === context.jobId)
                useAgentRunLiveStore.setState({ progress });
            },
            requestApproval,
            ...(sendUnredactedToCloud ? { sendUnredactedToCloud } : {}),
          }).then((result) => result.report)
        : runDesktopAgentSuite(suite, providers, {
            signal: context.signal,
            reportProgress: (progress: number) => {
              context.reportProgress(progress);
              if (useAgentRunLiveStore.getState().activeJobId === context.jobId)
                useAgentRunLiveStore.setState({ progress });
            },
            requestApproval,
            ...(sendUnredactedToCloud ? { sendUnredactedToCloud } : {}),
          }),
    {
      classifyResult: (report) => report.status,
      cancellationResult: (report) => ({ ...report, status: 'cancelled' }),
    }
  );
  useAgentRunLiveStore.setState({
    running: true,
    status: 'Running agent trials…',
    progress: 0,
    activeJobId: started.jobId,
    completedReport: null,
    persistenceError: null,
    navigationReportId: null,
  });
  void finishAgentRun(started.jobId, suite, started.result, currentOwner);
  return true;
}

export function cancelAgentRun(): boolean {
  const jobId = useAgentRunLiveStore.getState().activeJobId;
  if (!jobId) return false;
  denyQueuedAgentApprovals();
  const cancelled = engine.cancel(jobId);
  if (cancelled) useAgentRunLiveStore.setState({ status: 'Stopping…' });
  return cancelled;
}

/**
 * Discard a completed report that could not be saved so it stops blocking new
 * runs. The report is gone afterwards, so export it first if it matters.
 */
export function dismissAgentReport(): void {
  if (useAgentRunLiveStore.getState().running) return;
  useAgentRunLiveStore.setState({
    completedReport: null,
    persistenceError: null,
    navigationReportId: null,
  });
}

export async function retryAgentReportPersistence(): Promise<boolean> {
  const report = useAgentRunLiveStore.getState().completedReport;
  if (!report) return false;
  const persisted = await persistReport(report);
  if (persisted && currentOwner !== null && mountedOwners.has(currentOwner)) {
    useAgentRunLiveStore.setState({ navigationReportId: report.id });
  }
  return persisted;
}

async function finishAgentRun(
  jobId: string,
  suite: AgentSuite,
  result: Promise<AgentSuiteReport>,
  owner: number | null
): Promise<void> {
  try {
    const report = await result;
    if (useAgentRunLiveStore.getState().activeJobId !== jobId) return;
    await completeAgentRun(jobId, suite, report, owner, report.status !== 'cancelled');
  } catch (cause) {
    if (useAgentRunLiveStore.getState().activeJobId !== jobId) return;
    if (isRunCancelledWithResult<AgentSuiteReport>(cause)) {
      await completeAgentRun(jobId, suite, cause.result, owner, false);
      return;
    }
    const name = typeof cause === 'object' && cause && 'name' in cause ? cause.name : undefined;
    useAgentRunLiveStore.setState({
      status: name === 'AbortError' ? RUN_STATUS_LABEL.cancelled : errorMessage(cause),
    });
  } finally {
    if (useAgentRunLiveStore.getState().activeJobId === jobId) {
      // Only one run is active at a time, so any approval still queued belongs
      // to this run and can never be acted on now.
      denyQueuedAgentApprovals();
      useAgentRunLiveStore.setState({ running: false, activeJobId: null });
    }
    engine.release(jobId);
  }
}

async function completeAgentRun(
  jobId: string,
  suite: AgentSuite,
  report: AgentSuiteReport,
  owner: number | null,
  navigate: boolean
): Promise<void> {
  const snapshot = engine.get(jobId);
  const envelope = createAgentSuiteReportEnvelope(suite, report, {
    id: jobId,
    startedAt: snapshot?.startedAt ?? Date.now(),
    finishedAt: snapshot?.finishedAt ?? Date.now(),
  }) as AgentEnvelope;
  let sanitized: AgentEnvelope;
  let tooLarge = false;
  try {
    sanitized = sanitizeAgentSuiteReportForPersistence(envelope);
  } catch (cause) {
    if (!(cause instanceof AgentReportTooLargeError)) throw cause;
    // Don't drop the result: keep the redacted report live so it can be viewed
    // and exported, even though it can never be stored.
    sanitized = sanitizeAgentSuiteReportForExport(envelope);
    tooLarge = true;
  }
  // The sanitized envelope owns everything needed below; release the raw
  // runner result/controller before an IndexedDB write can stall or fail.
  engine.release(jobId);
  useAgentRunLiveStore.setState({
    completedReport: sanitized,
    status: RUN_STATUS_LABEL[report.status],
  });
  void queueTelemetry(report).catch(() => {
    useAgentRunLiveStore.setState({ telemetryStatus: 'Telemetry export failed.' });
  });
  if (tooLarge) {
    useAgentRunLiveStore.setState({
      persistenceError:
        'Report is too large to save (over the 2 MiB limit). Export it, then dismiss it to start another run.',
    });
    return;
  }
  const persisted = await persistReport(sanitized);
  if (navigate && persisted && owner !== null && mountedOwners.has(owner)) {
    useAgentRunLiveStore.setState({ navigationReportId: sanitized.id });
  }
}

async function queueTelemetry(report: AgentSuiteReport): Promise<void> {
  const config = useAiLabStore.getState().agentTelemetry;
  if (!config || !window.electron) return;
  const results = await Promise.all(
    report.results.map((result) =>
      window.electron!.aiLab.exportTelemetry({
        config,
        trace: projectTraceForTelemetry(result.trace),
      })
    )
  );
  const failed = results.filter((result) => !result.ok || result.delivery.status === 'failed');
  useAgentRunLiveStore.setState({
    telemetryStatus: failed.length
      ? `Telemetry export failed for ${failed.length} of ${results.length} trials. Run the suite again to retry.`
      : `Telemetry exported for ${results.length === 1 ? '1 trial' : `${results.length} trials`}.`,
  });
}

async function persistReport(report: AgentEnvelope): Promise<boolean> {
  try {
    await useAiLabStore.getState().saveRunReport(report);
    useAgentRunLiveStore.setState({ persistenceError: null, persistedReportId: report.id });
    return true;
  } catch (cause) {
    useAgentRunLiveStore.setState({
      persistenceError: `Could not save the report: ${errorMessage(cause)}`,
    });
    return false;
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
