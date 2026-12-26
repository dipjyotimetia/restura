'use client';

import { Download, MoreVertical, Pencil, Play, Plus, Trash2, Upload } from 'lucide-react';
import { type SubmitEvent, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { isNameTaken } from '@/features/collections/lib/names';
import { isImeComposing, isKeyPress } from '@/lib/shared/ime';
import { useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import {
  normalizeWorkflowName,
  type OwsStoredWorkflow,
  useWorkflowStore,
} from '@/store/useWorkflowStore';
import { isArazzoText, parseArazzoImport } from '../lib/arazzoIO';
import { exportWorkflow, parseWorkflowImport } from '../lib/workflowIO';
import { ArazzoWorkflowList } from './ArazzoWorkflowList';

interface WorkflowManagerProps {
  collectionId: string;
  onSelectWorkflow: (workflow: OwsStoredWorkflow) => void;
  onRunWorkflow: (workflow: OwsStoredWorkflow) => void;
}

export function WorkflowManager({
  collectionId,
  onSelectWorkflow,
  onRunWorkflow,
}: WorkflowManagerProps) {
  const workflows = useWorkflowStore(
    useShallow((state) =>
      state.workflows.filter((workflow) => workflow.collectionId === collectionId)
    )
  );
  const createNewWorkflow = useWorkflowStore((state) => state.createNewWorkflow);
  const addWorkflow = useWorkflowStore((state) => state.addWorkflow);
  const renameWorkflow = useWorkflowStore((state) => state.renameWorkflow);
  const removeWorkflow = useWorkflowStore((state) => state.removeWorkflow);
  const addArazzoDocument = useArazzoWorkflowStore((state) => state.addDocument);
  const arazzoCount = useArazzoWorkflowStore(
    (state) => state.documents.filter((document) => document.collectionId === collectionId).length
  );
  const [creating, setCreating] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<OwsStoredWorkflow | null>(null);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  /** The row to focus when it comes back from being renamed. */
  const renamedIdRef = useRef<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const workflowNames = useMemo(
    () => workflows.map((workflow) => workflow.document.document.name),
    [workflows]
  );

  // Stored names are slugs, so de-duplicate in slug space ("login-2", not
  // "login 2", which the store would re-slug onto an existing "login-2").
  const freeName = (wanted: string) => {
    const taken = new Set(workflowNames.map(normalizeWorkflowName));
    const base = normalizeWorkflowName(wanted);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    return name;
  };
  const create = (name: string) => {
    const workflow = createNewWorkflow(freeName(name), collectionId);
    addWorkflow(workflow);
    setCreating(false);
    onSelectWorkflow(workflow);
  };
  const rename = (workflow: OwsStoredWorkflow, name: string) => {
    const otherNames = workflowNames.filter((other) => other !== workflow.document.document.name);
    const nextName = normalizeWorkflowName(name);
    if (isNameTaken(nextName, otherNames)) {
      toast.error(`A workflow named "${nextName}" already exists`);
      return;
    }
    try {
      renameWorkflow(workflow.id, nextName);
    } catch (error) {
      toast.error(
        `Rename failed: ${error instanceof Error ? error.message : 'invalid workflow name'}`
      );
      return;
    }
    setRenamingId(null);
  };
  const exportArtifact = (workflow: OwsStoredWorkflow) => {
    const url = URL.createObjectURL(
      new Blob([exportWorkflow(workflow)], { type: 'application/json' })
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${workflow.document.document.name}.ows.json`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const importFiles = async (fileList: FileList) => {
    const files = await Promise.all(
      Array.from(fileList).map(async (file) => ({ name: file.name, text: await file.text() }))
    );
    // An Arazzo description is imported with the OpenAPI / AsyncAPI files
    // selected next to it; anything else is an OWS workflow artifact.
    if (files.some((file) => isArazzoText(file.text))) {
      const result = parseArazzoImport(files, collectionId);
      if (!result.ok) {
        toast.error(`Import failed: ${result.error}`);
        return;
      }
      addArazzoDocument(result.stored);
      const errors = result.issues.filter((issue) => issue.severity === 'error').length;
      const warnings = result.issues.length - errors;
      const title = result.stored.document.info?.title ?? result.stored.fileName;
      if (result.issues.length === 0) toast.success(`Imported Arazzo "${title}"`);
      else
        toast.warning(
          `Imported Arazzo "${title}" with ${errors} error${errors === 1 ? '' : 's'} and ${warnings} warning${warnings === 1 ? '' : 's'}; see Validation issues.`
        );
      return;
    }
    const [file] = files;
    if (file) importArtifact(file.text);
  };
  const importArtifact = (text: string) => {
    const result = parseWorkflowImport(text, collectionId);
    if (!result.ok) {
      toast.error(`Import failed: ${result.error}`);
      return;
    }
    const { document } = result.workflow;
    const name = freeName(document.document.name);
    const workflow = {
      ...result.workflow,
      document: { ...document, document: { ...document.document, name } },
    };
    addWorkflow(workflow);
    toast.success(`Imported "${name}"`);
    onSelectWorkflow(workflow);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between pr-2">
        <Button
          ref={newButtonRef}
          variant="ghost"
          size="sm"
          onClick={() => {
            renamedIdRef.current = null;
            setRenamingId(null);
            setCreating(true);
          }}
        >
          <Plus aria-hidden="true" />
          New workflow
        </Button>
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,application/yaml,text/yaml,.json,.yaml,.yml"
          multiple
          className="hidden"
          aria-label="Import workflow"
          onChange={(event) => {
            const files = event.target.files;
            if (files && files.length > 0) void importFiles(files);
            event.target.value = '';
          }}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          title="Import a workflow (JSON or YAML), or an Arazzo file with its OpenAPI and AsyncAPI files"
          aria-label="Import workflow JSON or YAML"
          onClick={() => importInputRef.current?.click()}
        >
          <Upload aria-hidden="true" />
        </Button>
      </div>
      {creating && (
        <WorkflowNameForm
          submitLabel="Create workflow"
          savedName={freeName}
          onSubmit={create}
          onCancel={() => {
            setCreating(false);
            newButtonRef.current?.focus();
          }}
        />
      )}
      {workflows.length === 0 && arazzoCount === 0 && !creating && (
        <p className="px-2 py-1 text-sp-12 text-sp-muted">No workflows yet.</p>
      )}
      {workflows.map((workflow) => {
        const { name } = workflow.document.document;
        if (workflow.id === renamingId) {
          return (
            <WorkflowNameForm
              key={workflow.id}
              initialName={name}
              submitLabel="Rename workflow"
              savedName={normalizeWorkflowName}
              onSubmit={(next) => rename(workflow, next)}
              onCancel={() => setRenamingId(null)}
            />
          );
        }
        return (
          <div
            key={workflow.id}
            className="group flex items-center rounded-sp-btn pr-2 hover:bg-sp-hover"
          >
            <button
              ref={(row) => {
                if (!row || renamedIdRef.current !== workflow.id) return;
                renamedIdRef.current = null;
                row.focus();
              }}
              type="button"
              className="min-w-0 flex-1 truncate rounded-sp-btn px-2 py-1.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
              aria-label={`Edit workflow ${name}`}
              onClick={() => onSelectWorkflow(workflow)}
            >
              {name}
            </button>
            <div className="flex gap-1 opacity-0 pointer-coarse:opacity-100 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                title="Run workflow"
                aria-label={`Run workflow ${name}`}
                onClick={() => {
                  onRunWorkflow(workflow);
                }}
              >
                <Play className="h-3.5 w-3.5" />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6"
                    aria-label={`Workflow actions for ${name}`}
                  >
                    <MoreVertical className="h-3.5 w-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => {
                      setCreating(false);
                      renamedIdRef.current = workflow.id;
                      setRenamingId(workflow.id);
                    }}
                  >
                    <Pencil className="mr-2 h-4 w-4" />
                    Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => exportArtifact(workflow)}>
                    <Download className="mr-2 h-4 w-4" />
                    Export workflow JSON
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="text-destructive"
                    onClick={() => setPendingDelete(workflow)}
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
      <ArazzoWorkflowList collectionId={collectionId} />
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title="Delete workflow?"
        description={`“${pendingDelete?.document.document.name ?? ''}” will be permanently deleted.`}
        confirmText="Delete workflow"
        variant="destructive"
        onConfirm={() => pendingDelete && removeWorkflow(pendingDelete.id)}
      />
    </div>
  );
}

/** Names a new or existing workflow in place, in the list. */
function WorkflowNameForm({
  initialName = '',
  submitLabel,
  savedName,
  onSubmit,
  onCancel,
}: {
  initialName?: string;
  submitLabel: string;
  /** What the store would keep for a typed name: only a to z, 0 to 9 and dashes. */
  savedName: (typed: string) => string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialName);
  const typed = name.trim();
  const saved = typed ? savedName(typed) : '';
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (typed) onSubmit(typed);
  };
  return (
    <form
      aria-label={submitLabel}
      className="space-y-2 px-2 py-1"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (isKeyPress(event, 'Escape')) onCancel();
        // The Enter that ends an IME conversion must not submit the form.
        if (event.key === 'Enter' && isImeComposing(event)) event.preventDefault();
      }}
    >
      <Input
        autoFocus
        aria-label="Workflow name"
        placeholder="Workflow name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      {typed && typed !== saved && (
        <p role="status" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          Saved as <b>{saved}</b>: names hold only a to z, 0 to 9 and dashes.
        </p>
      )}
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={!typed}>
          {submitLabel}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
