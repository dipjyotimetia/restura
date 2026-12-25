'use client';

import { errorText } from '@shared/arazzo/document';
import type { ArazzoExecutionResult } from '@shared/arazzo/executor';
import {
  Download,
  FileCode2,
  KeyRound,
  ListChecks,
  MoreVertical,
  Play,
  Square,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { useStopToClose } from '@/components/shared/useStopToClose';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { type ArazzoStoredDocument, useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { useArazzoWorkflowExecution } from '../hooks/useArazzoWorkflowExecution';
import { removeArazzoBrokerLogins } from '../lib/arazzoBrokerLogins';
import { arazzoIssues, exportArazzo } from '../lib/arazzoIO';
import { ArazzoBrokerLoginsDialog } from './ArazzoBrokerLoginsDialog';

function download(stored: ArazzoStoredDocument, format: 'yaml' | 'json') {
  const file = exportArazzo(stored, format);
  const url = URL.createObjectURL(new Blob([file.text], { type: file.mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Stable React keys for lists that may repeat an entry (a retried or goto'd
 * step, two issues at one path): the base key plus its occurrence count.
 */
export function occurrenceKeys<T>(items: readonly T[], base: (item: T) => string): [string, T][] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const key = base(item);
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    return [`${key}#${count}`, item];
  });
}

/** `name=url` lines → server overrides. */
export function parseServerLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) throw new Error(`Server override "${trimmed}" must look like name=url.`);
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

function IssuesDialog({ stored, onClose }: { stored: ArazzoStoredDocument; onClose: () => void }) {
  const issues = useMemo(() => arazzoIssues(stored.document, stored.sources), [stored]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader icon={ListChecks}>
          <DialogTitle>Validation: {stored.document.info?.title ?? stored.fileName}</DialogTitle>
          <DialogDescription>
            Errors stop the workflow that has them; warnings never block a run.
          </DialogDescription>
        </DialogHeader>
        {issues.length === 0 ? (
          <p className="text-sm text-muted-foreground">No issues.</p>
        ) : (
          <ul className="max-h-96 space-y-2 overflow-auto text-sm" aria-label="Arazzo issues">
            {occurrenceKeys(issues, (issue) => `${issue.code}|${issue.path}`).map(
              ([key, issue]) => (
                <li key={key} className="rounded-sp-btn border p-2">
                  <div
                    className={
                      issue.severity === 'error' ? 'font-medium text-destructive' : 'font-medium'
                    }
                  >
                    {issue.severity === 'error' ? 'Error' : 'Warning'} · {issue.code}
                    {issue.workflowId ? ` · ${issue.workflowId}` : ''}
                  </div>
                  <div className="font-mono text-xs text-muted-foreground">{issue.path}</div>
                  <div>{issue.message}</div>
                </li>
              )
            )}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RunDialog({ stored, onClose }: { stored: ArazzoStoredDocument; onClose: () => void }) {
  const ids = stored.document.workflows.map((workflow) => workflow.workflowId);
  const [workflowId, setWorkflowId] = useState(ids[0] ?? '');
  const [inputs, setInputs] = useState('{}');
  const [servers, setServers] = useState('');
  const { isRunning, result, run, stop } = useArazzoWorkflowExecution();
  const { requestClose, notice } = useStopToClose(isRunning, stop, onClose);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setError(null);
    let parsedInputs: unknown;
    let serverOverrides: Record<string, string>;
    try {
      parsedInputs = JSON.parse(inputs || '{}');
      if (
        typeof parsedInputs !== 'object' ||
        parsedInputs === null ||
        Array.isArray(parsedInputs)
      ) {
        throw new Error('Inputs must be a JSON object.');
      }
      serverOverrides = parseServerLines(servers);
    } catch (cause) {
      setError(errorText(cause));
      return;
    }
    await run({
      stored,
      workflowId,
      inputs: parsedInputs as Record<string, unknown>,
      serverOverrides,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader icon={Play}>
          <DialogTitle>Run Arazzo workflow</DialogTitle>
          <DialogDescription>
            {hasCapability('workflows.arazzoMessageSteps')
              ? 'HTTP, Kafka, MQTT and SSE steps run here, using short-lived connections that close when the run ends.'
              : 'HTTP steps run here. Kafka, MQTT and SSE steps run in the desktop app or the Restura CLI.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <label className="block">
            <span className="mb-1 block font-medium">Workflow</span>
            <select
              className="w-full rounded-sp-btn border border-sp-line bg-sp-field focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent px-2.5 py-1.5 text-sp-12"
              value={workflowId}
              onChange={(event) => setWorkflowId(event.target.value)}
            >
              {ids.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block font-medium">Inputs (JSON)</span>
            <textarea
              className="h-24 w-full rounded-sp-btn border border-sp-line bg-sp-field focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent px-2.5 py-1.5 text-sp-12 font-mono text-xs"
              value={inputs}
              onChange={(event) => setInputs(event.target.value)}
            />
          </label>
          <label className="block">
            <span className="mb-1 block font-medium">
              Server overrides (one source=url per line)
            </span>
            <textarea
              className="h-16 w-full rounded-sp-btn border border-sp-line bg-sp-field focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent px-2.5 py-1.5 text-sp-12 font-mono text-xs"
              placeholder="petstore=https://staging.example.com/v3"
              value={servers}
              onChange={(event) => setServers(event.target.value)}
            />
          </label>
          {error ? <p className="text-destructive">{error}</p> : null}
          {result ? <RunResult result={result} /> : null}
          {notice}
        </div>
        <DialogFooter>
          {isRunning ? (
            <Button variant="outline" onClick={stop}>
              <Square className="h-4 w-4" /> Stop
            </Button>
          ) : null}
          <Button disabled={isRunning || !workflowId} onClick={() => void start()}>
            <Play className="h-4 w-4" /> Run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RunResult({ result }: { result: ArazzoExecutionResult }) {
  return (
    <section className="space-y-2" aria-label="Arazzo run result">
      <div className={result.status === 'success' ? 'font-medium' : 'font-medium text-destructive'}>
        {result.workflowId}: {result.status}
        {result.error ? ` — ${result.error}` : ''}
      </div>
      <ul className="max-h-48 space-y-1 overflow-auto">
        {occurrenceKeys(result.steps, (step) => `${step.workflowId}/${step.stepId}`).map(
          ([key, step]) => (
            <li key={key} className="font-mono text-xs">
              {step.status === 'success' ? '✓' : '✗'} {'  '.repeat(step.depth)}
              {step.workflowId}/{step.stepId} [{step.kind}]
              {step.response ? ` ${step.response.statusCode}` : ''}
              {step.error ? ` — ${step.error}` : ''}
            </li>
          )
        )}
      </ul>
      {Object.keys(result.outputs).length > 0 ? (
        <pre className="max-h-32 overflow-auto rounded-sp-btn bg-sp-surface-lo p-2 text-xs">
          {JSON.stringify(result.outputs, null, 2)}
        </pre>
      ) : null}
    </section>
  );
}

export function ArazzoWorkflowList({ collectionId }: { collectionId: string }) {
  const documents = useArazzoWorkflowStore(
    useShallow((state) =>
      state.documents.filter((document) => document.collectionId === collectionId)
    )
  );
  const removeDocument = useArazzoWorkflowStore((state) => state.removeDocument);
  const [running, setRunning] = useState<ArazzoStoredDocument | null>(null);
  const [inspecting, setInspecting] = useState<ArazzoStoredDocument | null>(null);
  const [loginsFor, setLoginsFor] = useState<string | null>(null);
  const loginsDocument = documents.find((document) => document.id === loginsFor);
  const messageSteps = hasCapability('workflows.arazzoMessageSteps');
  const [pendingDelete, setPendingDelete] = useState<ArazzoStoredDocument | null>(null);

  if (documents.length === 0) return null;
  return (
    <div className="space-y-1">
      <h4 className="px-2 pt-2 text-xs font-medium uppercase text-muted-foreground">Arazzo</h4>
      {documents.map((stored) => {
        const title = stored.document.info?.title ?? stored.fileName;
        const issues = arazzoIssues(stored.document, stored.sources);
        const errors = issues.filter((issue) => issue.severity === 'error').length;
        return (
          <div
            key={stored.id}
            className="group flex items-center gap-2 rounded-sp-btn px-2 py-1.5 hover:bg-sp-hover"
          >
            <FileCode2 className="h-4 w-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{title}</div>
              <div className="text-xs text-muted-foreground">
                Arazzo {stored.document.arazzo} · {stored.document.workflows.length} workflow
                {stored.document.workflows.length === 1 ? '' : 's'}
                {issues.length > 0
                  ? ` · ${errors} error${errors === 1 ? '' : 's'}, ${issues.length - errors} warning${issues.length - errors === 1 ? '' : 's'}`
                  : ''}
              </div>
            </div>
            <div className="flex gap-1 opacity-0 pointer-coarse:opacity-100 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                title="Run Arazzo workflow"
                aria-label={`Run Arazzo workflows in ${title}`}
                onClick={() => setRunning(stored)}
              >
                <Play className="h-3.5 w-3.5" />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6"
                    aria-label={`Arazzo actions for ${title}`}
                  >
                    <MoreVertical className="h-3.5 w-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setInspecting(stored)}>
                    <ListChecks className="mr-2 h-4 w-4" />
                    Validation issues
                  </DropdownMenuItem>
                  {messageSteps ? (
                    <DropdownMenuItem onClick={() => setLoginsFor(stored.id)}>
                      <KeyRound className="mr-2 h-4 w-4" />
                      Broker logins
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => download(stored, 'yaml')}>
                    <Download className="mr-2 h-4 w-4" />
                    Export Arazzo YAML
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => download(stored, 'json')}>
                    <Download className="mr-2 h-4 w-4" />
                    Export Arazzo JSON
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="text-destructive"
                    onClick={() => setPendingDelete(stored)}
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        );
      })}
      {running ? <RunDialog stored={running} onClose={() => setRunning(null)} /> : null}
      {inspecting ? <IssuesDialog stored={inspecting} onClose={() => setInspecting(null)} /> : null}
      {loginsDocument ? (
        <ArazzoBrokerLoginsDialog stored={loginsDocument} onClose={() => setLoginsFor(null)} />
      ) : null}
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title="Delete Arazzo description?"
        description={`“${pendingDelete?.document.info?.title ?? pendingDelete?.fileName ?? ''}” will be permanently deleted.`}
        confirmText="Delete"
        variant="destructive"
        onConfirm={() => {
          if (pendingDelete) {
            // Stored broker passwords go with the document.
            if (messageSteps) void removeArazzoBrokerLogins(pendingDelete);
            removeDocument(pendingDelete.id);
            toast.success('Arazzo description deleted');
          }
        }}
      />
    </div>
  );
}
