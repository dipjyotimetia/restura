import { Play, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import {
  dismissPendingReport,
  resolveExecApproval,
  useEvalExecApproval,
} from '../hooks/useEvalRun';
import type { CostEstimate } from '../lib/costEstimate';
import type { EvalProgress } from '../lib/evalRunner';
import { ApprovalDialog } from './ApprovalDialog';
import { CostEstimateLine } from './CostEstimateLine';

interface EvalRunControlsProps {
  running: boolean;
  progress: EvalProgress | null;
  error: string | null;
  persistenceError: string | null;
  lastRunId: string | null;
  hasPendingReport: boolean;
  passCount: number;
  runDisabledReason: string | null;
  costEstimate?: CostEstimate | null;
  onRun: () => void;
  /** Run the eval once per effort level (low to max) for a pass rate against cost chart. */
  onSweepEffort?: () => void;
  /** Effort-sweep runs still queued after the current one. */
  sweepRemaining?: number;
  /** Download the eval as a `restura.eval` file for `restura eval run`. */
  onExportForCli?: () => void;
  onStop: () => void;
  onRetrySave: () => void;
  onOpenReport: (runId: string) => void;
}

/** Run controls and persisted progress for the module-scoped eval lifecycle. */
export function EvalRunControls({
  running,
  progress,
  error,
  persistenceError,
  lastRunId,
  hasPendingReport,
  passCount,
  runDisabledReason,
  costEstimate,
  onRun,
  onSweepEffort,
  sweepRemaining = 0,
  onExportForCli,
  onStop,
  onRetrySave,
  onOpenReport,
}: EvalRunControlsProps) {
  const execApproval = useEvalExecApproval();
  return (
    <div className="mt-6 space-y-2">
      {execApproval && (
        <ApprovalDialog
          key={`${execApproval.method} ${execApproval.origin}`}
          title="Send AI-generated request?"
          description={`The model wrote a ${execApproval.method} request to ${execApproval.origin}. Approving sends ${execApproval.method} requests there for the rest of this run, and GET, HEAD or OPTIONS requests to it will not ask again. Denying fails those results.`}
          details={`${execApproval.method} ${execApproval.url}`}
          approveLabel="Send requests"
          denyLabel="Don't send"
          onResolve={resolveExecApproval}
        />
      )}
      {running ? (
        <Button variant="destructive" size="cta" onClick={onStop} className="w-full">
          <Square className="h-3.5 w-3.5" /> Stop
        </Button>
      ) : (
        <Button
          variant="cta"
          size="cta"
          onClick={onRun}
          disabled={runDisabledReason !== null}
          className="w-full"
          title="Cmd/Ctrl+Enter"
        >
          <Play className="h-3.5 w-3.5" /> Run eval
        </Button>
      )}
      {!running && costEstimate && (
        <CostEstimateLine estimate={costEstimate} testId="eval-cost-estimate" />
      )}
      {!running && runDisabledReason && (
        <p className="text-sp-12 text-sp-muted">{runDisabledReason}</p>
      )}
      {!running && (onSweepEffort || onExportForCli) && (
        <div className="flex flex-wrap gap-2">
          {onSweepEffort && (
            <Button
              variant="outline"
              size="sm"
              onClick={onSweepEffort}
              disabled={runDisabledReason !== null}
              className="flex-1"
              title="Runs this eval once per effort level. The report compares pass rate and cost."
            >
              Run at each effort level
            </Button>
          )}
          {onExportForCli && (
            <Button
              variant="outline"
              size="sm"
              onClick={onExportForCli}
              disabled={runDisabledReason !== null}
              className="flex-1"
              title="Downloads a file for `restura eval run`. API keys are not exported; the file names an environment variable for each."
            >
              Export for CLI
            </Button>
          )}
        </div>
      )}
      {running && sweepRemaining > 0 && (
        <p className="text-sp-12 text-sp-muted">
          {sweepRemaining} more {sweepRemaining === 1 ? 'run' : 'runs'} after this one. Stop ends
          them all.
        </p>
      )}
      {error && <p className="text-sp-12 text-destructive">{error}</p>}
      {persistenceError && <p className="text-sp-12 text-destructive">{persistenceError}</p>}
      {hasPendingReport && (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="flex-1" onClick={onRetrySave}>
            Retry report save
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="flex-1"
            title="Discard the unsaved report so you can start a new run"
            onClick={dismissPendingReport}
          >
            Discard report
          </Button>
        </div>
      )}
      {/* Always mounted so screen readers pick up changes to its text. */}
      <p role="status" aria-live="polite" className="sr-only" data-testid="eval-run-status">
        {progress
          ? `Eval ${progress.done ? 'finished' : 'running'}: ${progress.completed} of ${progress.total} results in, ${passCount} passed`
          : ''}
      </p>
      {progress && (
        <div className="space-y-2">
          <div className="flex justify-between gap-3 text-sp-12 text-sp-muted tabular-nums">
            <span>
              {progress.completed} of {progress.total} done
            </span>
            <span>{passCount} passed</span>
          </div>
          <Progress value={(progress.completed / Math.max(1, progress.total)) * 100} />
          {progress.batch && !progress.done && (
            <p className="text-sp-12 text-sp-muted" data-testid="eval-batch-status">
              The provider has answered {progress.batch.answered} of {progress.batch.total}. Scoring
              starts when it has answered all.
            </p>
          )}
          {progress.done && lastRunId && (
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => onOpenReport(lastRunId)}
            >
              View report
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
