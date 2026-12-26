'use client';

import type { OwsExecutionStatus } from '@shared/ows/executor';
import {
  type OwsTaskSummary,
  owsFailureSummary,
  summarizeOwsSteps,
} from '@shared/ows/step-summary';
import { buildOwsGraph } from '@shared/ows/workflow-profile';
import { useMemo, useState } from 'react';
import { useStopToClose } from '@/components/shared/useStopToClose';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/shared/utils';
import { type OwsStoredWorkflow, workflowTitle } from '@/store/useWorkflowStore';
import { useOwsWorkflowExecution } from '../hooks/useOwsWorkflowExecution';

interface WorkflowExecutorProps {
  workflow: OwsStoredWorkflow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Names of the blocks along a task path, outermost first:
 * `/do/1/each/do/0/get` → `['each', 'get']`.
 */
function blockNames(taskPath: string): string[] {
  const names: string[] = [];
  const segments = taskPath.split('/');
  for (let i = 0; i < segments.length - 1; i++) {
    if (/^\d+$/.test(segments[i] ?? '')) names.push(segments[++i] ?? '');
  }
  return names;
}

const RUN_STATUS: Partial<Record<OwsExecutionStatus, string>> = {
  success: 'Run succeeded',
  failed: 'Run failed',
  stopped: 'Run stopped',
};

/** "failed (1 of 3 runs)" or "success (2 of 3 runs, 1 skipped)" for a task inside a loop. */
function taskStatusText(
  task: OwsTaskSummary | undefined,
  running: boolean,
  workflowRunning: boolean
): string {
  if (running) return 'running…';
  if (!task) return workflowRunning ? 'pending' : 'not run';
  if (task.runs === 1) return task.status;
  if (task.failures > 0) return `${task.status} (${task.failures} of ${task.runs} runs)`;
  if (task.skips > 0 && task.skips < task.runs) {
    return `${task.status} (${task.runs - task.skips} of ${task.runs} runs, ${task.skips} skipped)`;
  }
  return `${task.status} (${task.runs} runs)`;
}

export function WorkflowExecutor({ workflow, open, onOpenChange }: WorkflowExecutorProps) {
  const { isRunning, result, steps, runningPath, error, run, stop, getMutationSteps } =
    useOwsWorkflowExecution();
  const summaries = useMemo(() => summarizeOwsSteps(steps), [steps]);
  const failure =
    error ?? (result && result.status !== 'success' ? owsFailureSummary(result) : null);
  const [awaitingMutationConfirmation, setAwaitingMutationConfirmation] = useState(false);
  const close = () => {
    setAwaitingMutationConfirmation(false);
    onOpenChange(false);
  };
  const { requestClose, notice } = useStopToClose(isRunning, stop, close);
  const graphPaths = useMemo(() => {
    try {
      return buildOwsGraph(workflow.document).nodes.map((node) => node.id);
    } catch {
      return [];
    }
  }, [workflow.document]);

  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{workflowTitle(workflow)}</DialogTitle>
        </DialogHeader>
        <ScrollArea className="h-[390px]">
          <ol className="space-y-1 text-sm">
            {graphPaths.map((taskPath) => {
              const task = summaries.get(taskPath);
              const names = blockNames(taskPath);
              const running =
                isRunning &&
                (runningPath === taskPath || runningPath?.startsWith(`${taskPath}/`) === true);
              return (
                <li
                  key={taskPath}
                  className="rounded-sp-btn bg-sp-surface-lo px-3 py-2"
                  // A block inside another one is set in from it.
                  style={{ marginLeft: `${(names.length - 1) * 16}px` }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 break-words" title={taskPath}>
                      {names.at(-1)}
                    </span>
                    <span
                      className={cn(
                        'shrink-0',
                        task?.status === 'failed'
                          ? 'text-destructive'
                          : task?.status === 'skipped'
                            ? 'text-warning'
                            : 'text-muted-foreground'
                      )}
                    >
                      {taskStatusText(task, running, isRunning)}
                    </span>
                  </div>
                  {task?.error && (
                    <p className="mt-1 whitespace-pre-wrap break-words text-xs text-destructive">
                      {task.error}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </ScrollArea>
        {result?.output !== undefined && (
          <pre className="max-h-36 overflow-auto rounded-sp-btn bg-sp-surface-lo p-3 text-xs">
            {JSON.stringify(result.output, null, 2)}
          </pre>
        )}
        {failure && (
          <p role="alert" className="break-words text-sm text-destructive">
            {failure}
          </p>
        )}
        {awaitingMutationConfirmation && (
          <div className="rounded-sp-btn bg-warning/10 p-3 text-sm">
            <p className="font-medium">This workflow will run GraphQL mutations.</p>
            <ul className="mt-1 list-inside list-disc text-muted-foreground">
              {getMutationSteps(workflow).map((mutation) => (
                <li key={mutation.taskPath}>{mutation.name}</li>
              ))}
            </ul>
          </div>
        )}
        {notice}
        <DialogFooter className="sm:items-center">
          <p role="status" className="text-xs text-sp-muted sm:mr-auto">
            {result ? RUN_STATUS[result.status] : ''}
          </p>
          <Button variant="outline" onClick={requestClose}>
            Close
          </Button>
          {isRunning ? (
            <Button variant="destructive" onClick={stop}>
              Stop
            </Button>
          ) : (
            <>
              {awaitingMutationConfirmation && (
                <Button variant="outline" onClick={() => setAwaitingMutationConfirmation(false)}>
                  Cancel
                </Button>
              )}
              <Button
                onClick={() => {
                  if (awaitingMutationConfirmation) {
                    setAwaitingMutationConfirmation(false);
                    void run(workflow, { allowGraphqlMutations: true }).catch(() => undefined);
                    return;
                  }
                  if (getMutationSteps(workflow).length > 0) {
                    setAwaitingMutationConfirmation(true);
                    return;
                  }
                  void run(workflow).catch(() => undefined);
                }}
              >
                {awaitingMutationConfirmation ? 'Run mutations' : 'Run workflow'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
