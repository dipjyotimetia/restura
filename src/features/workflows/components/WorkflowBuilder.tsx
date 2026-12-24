'use client';

import { isOwsBindings } from '@shared/ows/bindings';
import { parseOwsWorkflowJson } from '@shared/ows/workflow-profile';
import { Check, Maximize2, Minimize2, Play, Redo2, Undo2, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { modLabel } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import { useUnsavedEditor } from '@/store/lib/unsavedEditors';
import { type OwsStoredWorkflow, useWorkflowStore } from '@/store/useWorkflowStore';
import { isTextEditingTarget, useUndoable } from '../hooks/useUndoable';
import { deriveOwsFlowModel, serializeOwsFlowModel } from '../lib/owsFlowMapper';
import { workflowEditorModelPath } from '../lib/workflowEditorMonaco';
import { WorkflowCanvas } from './WorkflowCanvas';
import { WorkflowJsonEditor } from './WorkflowJsonEditor';

interface WorkflowBuilderProps {
  workflow: OwsStoredWorkflow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRun: () => void;
}

function stringify(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/**
 * Native workflow authoring surface. The graph is a CSP-safe projection:
 * visual start/end rows are synthetic UI, never workflow semantics.
 */
export function WorkflowBuilder({
  workflow: initialWorkflow,
  open,
  onOpenChange,
  onRun,
}: WorkflowBuilderProps) {
  const liveWorkflow = useWorkflowStore((state) =>
    state.workflows.find((candidate) => candidate.id === initialWorkflow.id)
  );
  const workflow = liveWorkflow ?? initialWorkflow;
  const updateWorkflowArtifacts = useWorkflowStore((state) => state.updateWorkflowArtifacts);
  const [documentSource, setDocumentSource] = useState(() => stringify(workflow.document));
  const [bindingsSource, setBindingsSource] = useState(() => stringify(workflow.bindings));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('graph');
  const [fullscreen, setFullscreen] = useState(false);
  // The graph draft keeps its own undo history (the store only sees saves).
  const flow = useUndoable(() =>
    deriveOwsFlowModel(workflow.document, workflow.bindings, workflow.layout)
  );
  const flowModel = flow.value;
  // Layout is non-semantic, but it is still part of the editable graph
  // artifact. Keep it with the draft so Graph → JSON → Graph does not discard
  // positions or viewport changes before a save.
  const [layoutDraft, setLayoutDraft] = useState(() => workflow.layout);

  useEffect(() => {
    setDocumentSource(stringify(workflow.document));
    setBindingsSource(stringify(workflow.bindings));
    setError(null);
    setDirty(false);
    flow.reset(deriveOwsFlowModel(workflow.document, workflow.bindings, workflow.layout));
    setLayoutDraft(workflow.layout);
  }, [workflow.id, workflow.updatedAt]);

  useEffect(() => {
    setSaved(false);
  }, [workflow.id]);

  const changeTab = (nextTab: string) => {
    if (nextTab === activeTab) return;
    try {
      if (activeTab === 'graph') {
        const artifact = serializeOwsFlowModel(flowModel, workflow.document.document);
        setDocumentSource(stringify(artifact.document));
        setBindingsSource(stringify(artifact.bindings));
        setLayoutDraft(artifact.layout);
      } else {
        const document = parseOwsWorkflowJson(documentSource);
        const bindings = JSON.parse(bindingsSource) as unknown;
        if (!isOwsBindings(bindings)) {
          throw new Error('Workflow bindings must be a version 1 typed bindings document.');
        }
        flow.reset(deriveOwsFlowModel(document, bindings, layoutDraft));
      }
      setError(null);
      setActiveTab(nextTab);
    } catch (cause) {
      setSaved(false);
      setError(
        cause instanceof Error
          ? cause.message
          : 'Fix the current workflow draft before changing tabs.'
      );
    }
  };

  const save = (): string | null => {
    try {
      const artifact =
        activeTab === 'graph'
          ? serializeOwsFlowModel(flowModel, workflow.document.document)
          : (() => {
              const bindings = JSON.parse(bindingsSource) as unknown;
              if (!isOwsBindings(bindings)) {
                throw new Error('Workflow bindings must be a version 1 typed bindings document.');
              }
              return {
                document: parseOwsWorkflowJson(documentSource),
                bindings,
                layout: layoutDraft,
              };
            })();
      const document = artifact.document;
      const bindings = artifact.bindings;
      updateWorkflowArtifacts(workflow.id, document, bindings, artifact.layout);
      if (activeTab === 'graph') {
        setDocumentSource(stringify(document));
        setBindingsSource(stringify(bindings));
        setLayoutDraft(artifact.layout);
      }
      setError(null);
      setSaved(true);
      setDirty(false);
      return null;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Invalid workflow artifact.';
      setSaved(false);
      setError(message);
      return message;
    }
  };

  useUnsavedEditor(dirty, {
    id: `workflow:${workflow.id}`,
    name: `Workflow "${workflow.document.document.name}"`,
    save,
    discard: () => setDirty(false),
  });

  const requestClose = () => {
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) requestClose();
      }}
    >
      <DialogContent
        className={cn(
          'flex flex-col',
          fullscreen
            ? 'h-[100dvh] w-[100vw] max-w-none rounded-none'
            : 'h-[min(88vh,820px)] max-w-[min(96vw,1400px)]'
        )}
        onKeyDown={(event) => {
          // Graph undo/redo; text fields and Monaco keep their own Cmd+Z.
          if (activeTab !== 'graph' || isTextEditingTarget(event.target)) return;
          if (!(event.metaKey || event.ctrlKey)) return;
          const key = event.key.toLowerCase();
          if (key === 'z' && !event.shiftKey && flow.canUndo) {
            event.preventDefault();
            flow.undo();
            setDirty(true);
          } else if (((key === 'z' && event.shiftKey) || key === 'y') && flow.canRedo) {
            event.preventDefault();
            flow.redo();
            setDirty(true);
          }
        }}
      >
        <DialogHeader icon={Workflow}>
          <DialogTitle>Workflow: {workflow.document.document.name}</DialogTitle>
        </DialogHeader>
        <Tabs value={activeTab} onValueChange={changeTab} className="min-h-0 flex-1 flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="graph">Graph</TabsTrigger>
              <TabsTrigger value="document">Workflow JSON</TabsTrigger>
              <TabsTrigger value="bindings">Inputs &amp; variables</TabsTrigger>
            </TabsList>
            <div className="flex items-center shrink-0 gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={activeTab !== 'graph' || !flow.canUndo}
                onClick={() => {
                  flow.undo();
                  setDirty(true);
                }}
                aria-label="Undo graph change"
                title={`Undo (${modLabel('Z')})`}
              >
                <Undo2 className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={activeTab !== 'graph' || !flow.canRedo}
                onClick={() => {
                  flow.redo();
                  setDirty(true);
                }}
                aria-label="Redo graph change"
                title={`Redo (${modLabel('Shift+Z')})`}
              >
                <Redo2 className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-pressed={fullscreen}
                onClick={() => setFullscreen((v) => !v)}
                aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
                title={fullscreen ? 'Exit full screen' : 'Full screen'}
              >
                {fullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </Button>
            </div>
          </div>
          <TabsContent
            value="document"
            forceMount
            hidden={activeTab !== 'document'}
            className="min-h-0 flex-1 space-y-2"
          >
            <p className="text-sm text-muted-foreground">
              Advanced workflow definition. JSON only; the Restura-safe profile is runnable.
            </p>
            <WorkflowJsonEditor
              ariaLabel="Workflow JSON"
              document="workflow"
              modelPath={workflowEditorModelPath(workflow.id, 'workflow')}
              value={documentSource}
              workflowSource={documentSource}
              onChange={(next) => {
                setDocumentSource(next);
                setSaved(false);
                setDirty(true);
              }}
            />
          </TabsContent>
          <TabsContent
            value="bindings"
            forceMount
            hidden={activeTab !== 'bindings'}
            className="min-h-0 flex-1 space-y-2"
          >
            <p className="text-sm text-muted-foreground">
              Values the workflow reads at run time, as typed task-path references. Credentials and
              executable behavior are rejected.
            </p>
            <WorkflowJsonEditor
              ariaLabel="Workflow bindings JSON"
              document="bindings"
              modelPath={workflowEditorModelPath(workflow.id, 'bindings')}
              value={bindingsSource}
              workflowSource={documentSource}
              onChange={(next) => {
                setBindingsSource(next);
                setSaved(false);
                setDirty(true);
              }}
            />
          </TabsContent>
          <TabsContent value="graph" className="min-h-0 flex-1">
            <WorkflowCanvas
              collectionId={workflow.collectionId}
              model={flowModel}
              onChange={(next, update) => {
                flow.set(next, update);
                setDirty(true);
                setSaved(false);
              }}
            />
          </TabsContent>
        </Tabs>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {saved && (
          <p className="flex items-center gap-1 text-sm text-success">
            <Check className="h-4 w-4" /> Saved as a validated workflow.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={requestClose}>
            Close
          </Button>
          <Button variant="outline" onClick={save}>
            Validate & save
          </Button>
          <Button
            disabled={dirty}
            onClick={onRun}
            title={dirty ? 'Save changes before running' : undefined}
          >
            <Play className="h-4 w-4" />
            {dirty ? 'Save before running' : 'Run'}
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard unsaved workflow changes?"
        description="Your graph, workflow JSON, or bindings edits will be lost."
        confirmText="Discard changes"
        variant="destructive"
        onConfirm={() => {
          setDiscardOpen(false);
          setDirty(false);
          onOpenChange(false);
        }}
      />
    </Dialog>
  );
}
