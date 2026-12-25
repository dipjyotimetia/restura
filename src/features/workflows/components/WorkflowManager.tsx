'use client';

import { Download, MoreVertical, Pencil, Play, Plus, Trash2, Upload, Workflow } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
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
import { Input } from '@/components/ui/input';
import { isNameTaken } from '@/features/collections/lib/names';
import { isKeyPress } from '@/lib/shared/ime';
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
  const [showNewDialog, setShowNewDialog] = useState(false);
  const [editingWorkflow, setEditingWorkflow] = useState<OwsStoredWorkflow | null>(null);
  const [workflowName, setWorkflowName] = useState('');
  const [pendingDelete, setPendingDelete] = useState<OwsStoredWorkflow | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const workflowNames = useMemo(
    () => workflows.map((workflow) => workflow.document.document.name),
    [workflows]
  );

  const openNewDialog = () => {
    // A cancelled rename leaves its name in the field the two dialogs share.
    setWorkflowName('');
    setShowNewDialog(true);
  };
  // Stored names are slugs, so de-duplicate in slug space ("login-2", not
  // "login 2", which the store would re-slug onto an existing "login-2").
  const freeName = (wanted: string) => {
    const taken = new Set(workflowNames.map(normalizeWorkflowName));
    const base = normalizeWorkflowName(wanted);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    return name;
  };
  const create = () => {
    if (!workflowName.trim()) return;
    const workflow = createNewWorkflow(freeName(workflowName), collectionId);
    addWorkflow(workflow);
    setWorkflowName('');
    setShowNewDialog(false);
    onSelectWorkflow(workflow);
  };
  const rename = () => {
    if (!editingWorkflow || !workflowName.trim()) return;
    const otherNames = workflowNames.filter(
      (name) => name !== editingWorkflow.document.document.name
    );
    const nextName = normalizeWorkflowName(workflowName);
    if (isNameTaken(nextName, otherNames)) {
      toast.error(`A workflow named "${nextName}" already exists`);
      return;
    }
    try {
      renameWorkflow(editingWorkflow.id, nextName);
    } catch (error) {
      toast.error(
        `Rename failed — ${error instanceof Error ? error.message : 'invalid workflow name'}`
      );
      return;
    }
    setEditingWorkflow(null);
    setWorkflowName('');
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
        toast.error(`Import failed — ${result.error}`);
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
      toast.error(`Import failed — ${result.error}`);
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
    <div className="space-y-2">
      <div className="flex items-center justify-between px-2">
        {/* The collection row above already names the group; keep this quiet. */}
        <h3 className="text-sp-11 font-medium text-sp-dim">Workflows</h3>
        <div className="flex gap-0.5">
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
            size="icon"
            className="h-6 w-6"
            title="Import workflow JSON or YAML, or an Arazzo file with its OpenAPI / AsyncAPI files"
            aria-label="Import workflow JSON or YAML"
            onClick={() => importInputRef.current?.click()}
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title="New workflow"
            aria-label="New workflow"
            onClick={openNewDialog}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      {workflows.length === 0 && arazzoCount === 0 ? (
        <div className="flex flex-col items-start gap-2.5 px-2 py-3">
          <p className="text-sp-12 leading-relaxed text-sp-muted">
            Chain saved requests, passing values from one response into the next.
          </p>
          <Button size="sm" variant="outline" onClick={openNewDialog}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New workflow
          </Button>
        </div>
      ) : (
        <div className="space-y-1">
          {workflows.map((workflow) => (
            <div
              key={workflow.id}
              className="group flex items-center gap-2 rounded-sp-btn px-2 py-1.5 hover:bg-sp-hover"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                aria-label={`Edit workflow ${workflow.document.document.name}`}
                onClick={() => onSelectWorkflow(workflow)}
              >
                <Workflow className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">
                    {workflow.document.document.name}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {Object.keys(workflow.bindings.tasks).length} bound call
                    {Object.keys(workflow.bindings.tasks).length === 1 ? '' : 's'}
                  </div>
                </div>
              </button>
              <div className="flex gap-1 opacity-0 pointer-coarse:opacity-100 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  title="Run workflow"
                  aria-label={`Run workflow ${workflow.document.document.name}`}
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
                      aria-label={`Workflow actions for ${workflow.document.document.name}`}
                    >
                      <MoreVertical className="h-3.5 w-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={() => {
                        setEditingWorkflow(workflow);
                        setWorkflowName(workflow.document.document.name);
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
          ))}
        </div>
      )}
      <ArazzoWorkflowList collectionId={collectionId} />
      <Dialog open={showNewDialog} onOpenChange={setShowNewDialog}>
        <DialogContent>
          <DialogHeader icon={Workflow}>
            <DialogTitle>Create workflow</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            aria-label="Workflow name"
            placeholder="Workflow name"
            value={workflowName}
            onChange={(event) => setWorkflowName(event.target.value)}
            onKeyDown={(event) => isKeyPress(event, 'Enter') && create()}
          />
          <SavedName typed={workflowName} saved={freeName(workflowName)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNewDialog(false)}>
              Cancel
            </Button>
            <Button disabled={!workflowName.trim()} onClick={create}>
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!editingWorkflow} onOpenChange={(open) => !open && setEditingWorkflow(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename workflow</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            aria-label="Workflow name"
            value={workflowName}
            onChange={(event) => setWorkflowName(event.target.value)}
            onKeyDown={(event) => isKeyPress(event, 'Enter') && rename()}
          />
          <SavedName typed={workflowName} saved={normalizeWorkflowName(workflowName)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingWorkflow(null)}>
              Cancel
            </Button>
            <Button disabled={!workflowName.trim()} onClick={rename}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title="Delete workflow?"
        description={`“${pendingDelete?.document.document.name ?? ''}” will be permanently deleted.`}
        confirmText="Delete"
        variant="destructive"
        onConfirm={() => pendingDelete && removeWorkflow(pendingDelete.id)}
      />
    </div>
  );
}

/** Workflow names are plain identifiers, so say what a typed one becomes. */
function SavedName({ typed, saved }: { typed: string; saved: string }) {
  if (!typed.trim() || typed.trim() === saved) return null;
  return (
    <p role="status" className="text-xs text-muted-foreground">
      Saved as <b>{saved}</b>: names hold only a to z, 0 to 9 and dashes.
    </p>
  );
}
