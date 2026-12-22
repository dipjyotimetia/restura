'use client';

import { buildOwsGraph } from '@shared/ows/workflow-profile';
import { Play, Square } from 'lucide-react';
import { useMemo, useState } from 'react';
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
import type { OwsStoredWorkflow } from '@/store/useWorkflowStore';
import { useOwsWorkflowExecution } from '../hooks/useOwsWorkflowExecution';

interface WorkflowExecutorProps {
  workflow: OwsStoredWorkflow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function WorkflowExecutor({ workflow, open, onOpenChange }: WorkflowExecutorProps) {
  const { isRunning, result, steps, error, run, stop, getMutationSteps } =
    useOwsWorkflowExecution();
  const [awaitingMutationConfirmation, setAwaitingMutationConfirmation] = useState(false);
  const close = () => {
    stop();
    setAwaitingMutationConfirmation(false);
    onOpenChange(false);
  };
  const graphPaths = useMemo(() => {
    try {
      return buildOwsGraph(workflow.document).nodes.map((node) => node.id);
    } catch {
      return [];
    }
  }, [workflow.document]);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) stop();
        onOpenChange(nextOpen);
      }}
    >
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
          policy-enforced protocol adapter.
        </p>
        <ScrollArea className="h-[390px]">
          <ol className="space-y-2 text-sm">
            <li className="rounded-sp-btn bg-sp-surface-lo px-3 py-2 font-medium">
              Start (visual only)
            </li>
            {graphPaths.map((taskPath) => {
              const step = steps.find((candidate) => candidate.taskPath === taskPath);
              return (
                <li
                  key={taskPath}
                  className="flex items-center justify-between rounded-sp-btn border border-sp-line bg-sp-surface px-3 py-2"
                >
                  <code className="text-xs">{taskPath}</code>
                  <span
                    className={
                      step?.status === 'failed'
                        ? 'text-destructive'
                        : step?.status === 'skipped'
                          ? 'text-warning'
                          : 'text-muted-foreground'
                    }
                  >
                    {step?.status ?? 'pending'}
                  </span>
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
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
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
        <DialogFooter>
          <Button variant="outline" onClick={close}>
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
