import { Download, Gauge, Play, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Stat } from '@/components/ui/spatial';
import {
  dismissPendingReport,
  resolveExecApproval,
  useEvalExecApproval,
} from '../hooks/useEvalRun';
import type { EvalProgress } from '../lib/evalRunner';
import { ApprovalDialog } from './ApprovalDialog';
import { StatusChip } from './StatusChip';

interface EvalRunControlsProps {
  running: boolean;
  progress: EvalProgress | null;
  error: string | null;
  persistenceError: string | null;
  lastRunId: string | null;
  hasPendingReport: boolean;
  passCount: number;
  runDisabledReason: string | null;
  onRun: () => void;
  /** Run the eval once per effort level (low to max) for a quality-vs-cost chart. */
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
    <div className="mt-4 space-y-2 border-t border-sp-line pt-4">
      {execApproval && (
        <ApprovalDialog
          key={`${execApproval.method} ${execApproval.origin}`}
          title="Send AI-generated request?"
          description={`The model wrote a ${execApproval.method} request to ${execApproval.origin}. Approving sends ${execApproval.method} requests there for the rest of this run, and GET, HEAD or OPTIONS requests to it will not ask again. Denying fails those cells.`}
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
      {!running && onSweepEffort && (
        <Button
          variant="outline"
          size="sm"
          onClick={onSweepEffort}
          disabled={runDisabledReason !== null}
          className="w-full"
          title="Run this eval at each effort level, low to max, one after another, then compare quality against cost in the report"
        >
          <Gauge className="h-3.5 w-3.5" /> Sweep effort
        </Button>
      )}
      {running && sweepRemaining > 0 && (
        <p className="text-sp-11 text-sp-muted">
          Effort sweep: {sweepRemaining} more {sweepRemaining === 1 ? 'run' : 'runs'} after this
          one. Stop ends the sweep.
        </p>
      )}
      {!running && onExportForCli && (
        <Button
          variant="outline"
          size="sm"
          onClick={onExportForCli}
          disabled={runDisabledReason !== null}
          className="w-full"
          title="Download for `restura eval run` in CI. API keys are not exported; each endpoint names an environment variable."
        >
          <Download className="h-3.5 w-3.5" /> Export for CLI
        </Button>
      )}
      {!running && runDisabledReason && (
        <p className="text-sp-11 text-sp-muted">{runDisabledReason}</p>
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
          ? `Eval ${progress.done ? 'finished' : 'running'}: ${progress.completed} of ${progress.total} cells complete, ${passCount} passed`
          : ''}
      </p>
      {progress && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <StatusChip state={progress.done ? 'done' : 'running'} />
            <div className="flex gap-6">
              <Stat label="Cells" value={`${progress.completed}/${progress.total}`} />
              <Stat label="Passed" value={passCount} />
            </div>
          </div>
          <Progress value={(progress.completed / Math.max(1, progress.total)) * 100} />
          {progress.batch && !progress.done && (
            <p className="text-sp-11 text-sp-muted" data-testid="eval-batch-status">
              Waiting for the provider batch: {progress.batch.answered} of {progress.batch.total}{' '}
              answers back. Scoring starts when every batch ends.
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
