'use client';

import {
  type OwsTaskSummary,
  owsFailureSummary,
  summarizeOwsSteps,
} from '@shared/ows/step-summary';
import { buildOwsGraph } from '@shared/ows/workflow-profile';
import { Play, Square } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useStopToClose } from '@/components/shared/useStopToClose';
import { Badge } from '@/components/ui/badge';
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
import type { OwsStoredWorkflow } from '@/store/useWorkflowStore';
import { useOwsWorkflowExecution } from '../hooks/useOwsWorkflowExecution';

interface WorkflowExecutorProps {
  workflow: OwsStoredWorkflow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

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
          <DialogTitle className="flex items-center gap-2">
            {workflow.document.document.name}
            {result && (
              <Badge variant={result.status === 'success' ? 'default' : 'destructive'}>
                {result.status}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Bound calls resolve only to saved HTTP or GraphQL resources and run through the normal
          policy-enforced protocol adapter. Each request also appears in the Console.
        </p>
        <ScrollArea className="h-[390px]">
          <ol className="space-y-2 text-sm">
            <li className="rounded-sp-btn bg-sp-surface-lo px-3 py-2 font-medium">
              Start (visual only)
            </li>
            {graphPaths.map((taskPath) => {
              const task = summaries.get(taskPath);
              const running =
                isRunning &&
                (runningPath === taskPath || runningPath?.startsWith(`${taskPath}/`) === true);
              return (
                <li
                  key={taskPath}
                  className="rounded-sp-btn border border-sp-line bg-sp-surface px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-3">
                    <code className="min-w-0 break-all text-xs">{taskPath}</code>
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
            <li className="rounded-sp-btn bg-sp-surface-lo px-3 py-2 font-medium">
              End (visual only)
            </li>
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
          <div className="rounded-sp-btn border border-warning/50 bg-warning/10 p-3 text-sm">
            <p className="font-medium">This workflow will run GraphQL mutations.</p>
            <ul className="mt-1 list-inside list-disc text-muted-foreground">
              {getMutationSteps(workflow).map((mutation) => (
                <li key={mutation.taskPath}>{mutation.name}</li>
              ))}
            </ul>
          </div>
        )}
        {notice}
        <DialogFooter>
          <Button variant="outline" onClick={requestClose}>
            Close
          </Button>
          {isRunning ? (
            <Button variant="destructive" onClick={stop}>
              <Square className="h-4 w-4" />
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
                <Play className="h-4 w-4" />
                {awaitingMutationConfirmation ? 'Confirm & run' : 'Run workflow'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
