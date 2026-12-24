'use client';

import {
  Background,
  Controls,
  type Edge,
  MiniMap,
  type Node,
  type NodeChangeset,
  ReactFlow,
  ReactFlowProvider,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { owsResourceId } from '@shared/ows/bindings';
import {
  Braces,
  Clock3,
  FileText,
  FolderTree,
  GitBranch,
  List,
  ShieldCheck,
  Trash2,
  Type,
  Variable,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { wholeNumber } from '@/hooks/useNumberDraft';
import { useCollectionStore } from '@/store/useCollectionStore';
import { isTextEditingTarget, type UndoableUpdate } from '../hooks/useUndoable';
import { flattenRequests } from '../lib/collectionHelpers';
import type { WorkflowBlock, WorkflowBlockKind, WorkflowFlowModel } from '../lib/owsFlowMapper';
import { uniqueBlockName } from '../lib/workflowBlocks';
import './WorkflowCanvas.css';
import { WorkflowSetKeyInput } from './WorkflowSetKeyInput';

interface WorkflowCanvasProps {
  collectionId: string;
  model: WorkflowFlowModel;
  /** `update` tells an undo history how to record the change (coalesce / skip). */
  onChange: (model: WorkflowFlowModel, update?: UndoableUpdate) => void;
}

const labels: Record<WorkflowBlockKind, string> = {
  do: 'Sequence',
  for: 'For each',
  set: 'Set value',
  try: 'Try / catch',
  wait: 'Wait',
  call: 'Saved HTTP request',
};

function draftId(): string {
  return `draft-${crypto.randomUUID()}`;
}

function appendBlock(model: WorkflowFlowModel, kind: WorkflowBlockKind): WorkflowFlowModel {
  const prefix =
    kind === 'do'
      ? 'sequence'
      : kind === 'for'
        ? 'each'
        : kind === 'set'
          ? 'set'
          : kind === 'try'
            ? 'try'
            : kind === 'wait'
              ? 'wait'
              : 'request';
  const name = uniqueBlockName(model.blocks, prefix);
  const block: WorkflowBlock = {
    id: draftId(),
    name,
    kind,
    position: { x: 260, y: model.blocks.length * 140 + 100 },
  };

  if (kind === 'do') {
    block.children = [
      {
        id: draftId(),
        name: 'wait1',
        kind: 'wait',
        position: { x: 0, y: 0 },
        wait: { milliseconds: 0 },
      },
    ];
  }
  if (kind === 'for') {
    block.for = { each: 'item', at: 'index', in: '${.value}' };
    block.children = [
      {
        id: draftId(),
        name: 'save1',
        kind: 'set',
        position: { x: 0, y: 0 },
        set: { last: '${.item}' },
      },
    ];
  }
  if (kind === 'set') block.set = { value: null };
  if (kind === 'wait') block.wait = { milliseconds: 0 };
  if (kind === 'try') {
    block.children = [
      {
        id: draftId(),
        name: 'attempt1',
        kind: 'wait',
        position: { x: 0, y: 0 },
        wait: { milliseconds: 0 },
      },
    ];
    block.catchAs = 'error';
    block.catchChildren = [
      {
        id: draftId(),
        name: 'recover1',
        kind: 'set',
        position: { x: 0, y: 0 },
        set: { recovered: true },
      },
    ];
  }

  return { ...model, blocks: [...model.blocks, block] };
}

function updateBlock(
  model: WorkflowFlowModel,
  id: string,
  update: (block: WorkflowBlock) => WorkflowBlock
): WorkflowFlowModel {
  return {
    ...model,
    blocks: model.blocks.map((block) => (block.id === id ? update(block) : block)),
  };
}

function removeBlock(model: WorkflowFlowModel, id: string): WorkflowFlowModel {
  return { ...model, blocks: model.blocks.filter((block) => block.id !== id) };
}

function CanvasInner({ collectionId, model, onChange }: WorkflowCanvasProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const hasReceivedInitialMove = useRef(false);
  const collection = useCollectionStore((state) =>
    state.collections.find((candidate) => candidate.id === collectionId)
  );
  const requests = useMemo(
    () =>
      collection
        ? flattenRequests(collection.items).filter((request) => request.kind === 'http')
        : [],
    [collection]
  );
  const selected = model.blocks.find((block) => block.id === selectedId);
  const terminalPositions = useMemo(() => {
    const first = model.blocks[0];
    const last = model.blocks.at(-1);
    if (!first || !last) {
      return { start: { x: 310, y: 72 }, end: { x: 310, y: 250 } };
    }
    const terminalX = Math.max(0, first.position.x + 35);
    return {
      start: { x: terminalX, y: Math.max(0, first.position.y - 108) },
      end: { x: Math.max(0, last.position.x + 35), y: last.position.y + 106 },
    };
  }, [model.blocks]);

  // React Flow reports node sizes as 'dimensions' changes; the minimap (and
  // fitView) need them echoed back on controlled nodes.
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});

  const nodes = useMemo<Node[]>(() => {
    const withSize = (node: Node): Node => {
      const size = measured[node.id];
      return size ? { ...node, measured: size } : node;
    };
    const blocks = model.blocks.map((block) => ({
      id: block.id,
      position: block.position,
      data: {
        label:
          block.kind === 'call'
            ? `${'protocol' in (block.binding ?? {}) ? 'GQL' : (block.method ?? 'HTTP')} · ${block.binding?.resourceId ?? 'Choose request'}`
            : block.kind === 'do'
              ? `${block.condition ? 'Condition' : labels[block.kind]} · ${block.children?.length ?? 0} blocks`
              : block.kind === 'for'
                ? `${labels[block.kind]} · ${block.for?.in ?? 'Choose array'}`
                : block.kind === 'try'
                  ? `${labels[block.kind]} · ${block.children?.length ?? 0} attempt blocks`
                  : `${labels[block.kind]} · ${block.name}`,
      },
      selected: block.id === selectedId,
      className: `workflow-canvas__node workflow-canvas__node--${block.kind}`,
      style: { width: 220 },
    }));
    return [
      {
        id: '__start',
        position: terminalPositions.start,
        data: { label: 'START' },
        draggable: false,
        selectable: false,
        className: 'workflow-canvas__node workflow-canvas__node--terminal',
        style: { width: 150 },
      },
      ...blocks,
      {
        id: '__end',
        position: terminalPositions.end,
        data: { label: model.output ? 'END · OUTPUT' : 'END' },
        draggable: false,
        selectable: false,
        className: 'workflow-canvas__node workflow-canvas__node--terminal',
        style: { width: 150 },
      },
    ].map(withSize);
  }, [model.blocks, model.output, selectedId, terminalPositions, measured]);

  const edges = useMemo<Edge[]>(() => {
    const ids = ['__start', ...model.blocks.map((block) => block.id), '__end'];
    return ids.slice(1).map((target, index) => ({
      id: `${ids[index]}-${target}`,
      source: ids[index]!,
      target,
      type: 'smoothstep',
    }));
  }, [model.blocks]);

  const onNodesChange = (changes: NodeChangeset) => {
    const moved = new Map<string, { x: number; y: number }>();
    const sized: Record<string, { width: number; height: number }> = {};
    for (const change of changes) {
      if (change.type === 'position' && change.position) {
        moved.set(change.id, change.position);
      } else if (change.type === 'dimensions' && change.dimensions) {
        sized[change.id] = change.dimensions;
      }
    }
    if (Object.keys(sized).length > 0) setMeasured((prev) => ({ ...prev, ...sized }));
    if (moved.size === 0) return;
    onChange(
      {
        ...model,
        blocks: model.blocks.map((block) =>
          moved.has(block.id) ? { ...block, position: moved.get(block.id)! } : block
        ),
      },
      // One drag of a node is one undo step.
      { coalesce: `move:${[...moved.keys()].join(',')}` }
    );
  };

  const deleteSelected = () => {
    if (!selected) return;
    onChange(removeBlock(model, selected.id));
    setSelectedId(null);
  };

  // Delete / Backspace removes the selected block. Clicking a React Flow node
  // doesn't move focus into the canvas, so listen on the document (the
  // builder is modal) — but never while the user is typing in a field.
  const deleteRef = useRef(deleteSelected);
  deleteRef.current = deleteSelected;
  useEffect(() => {
    if (!selectedId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTextEditingTarget(event.target)) return;
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      event.preventDefault();
      deleteRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedId]);

  // Inspector edits coalesce per focused field, so typing a name is one step.
  const onFieldChange = (next: WorkflowFlowModel) =>
    onChange(next, {
      coalesce: `field:${(document.activeElement as HTMLElement | null)?.id ?? ''}:${selectedId ?? ''}`,
    });

  const addRequest = (request: (typeof requests)[number]) => {
    const resourceId = owsResourceId(request.segments);
    const next = appendBlock(model, 'call');
    const block = next.blocks.at(-1);
    if (!block) return;
    block.method = request.method;
    block.binding = {
      kind: 'saved-request',
      call: 'http',
      ...(request.workflowProtocol === 'graphql' ? { protocol: 'graphql' as const } : {}),
      resourceId,
    };
    onChange(next);
    setSelectedId(block.id);
  };

  const addDataBlock = (value: unknown) => {
    const next = appendBlock(model, 'set');
    const block = next.blocks.at(-1);
    if (block) block.set = { value };
    onChange(next);
    setSelectedId(block?.id ?? null);
  };

  return (
    <div className="workflow-canvas grid h-full min-h-[420px] min-w-0 grid-cols-[250px_minmax(0,1fr)_290px] overflow-hidden rounded-sp-card border max-lg:grid-cols-[200px_minmax(0,1fr)_220px] max-md:grid-cols-1 max-md:grid-rows-[170px_minmax(240px,1fr)_auto]">
      <aside className="workflow-canvas__palette border-r p-3 max-md:border-r-0 max-md:border-b">
        <p className="workflow-canvas__section-label">Add block</p>
        <div className="workflow-canvas__palette-group">
          {(
            [
              ['do', FolderTree],
              ['for', List],
              ['try', ShieldCheck],
              ['set', Variable],
              ['wait', Clock3],
            ] as const
          ).map(([kind, Icon]) => (
            <Button
              key={kind}
              variant="ghost"
              className="workflow-canvas__palette-button"
              aria-label={labels[kind]}
              onClick={() => {
                const next = appendBlock(model, kind);
                onChange(next);
                setSelectedId(next.blocks.at(-1)?.id ?? null);
              }}
            >
              <span className="workflow-canvas__palette-icon">
                <Icon className="h-4 w-4" />
              </span>
              <span>
                <b>{labels[kind]}</b>
                <small>
                  {kind === 'do'
                    ? 'Group steps in order'
                    : kind === 'for'
                      ? 'Iterate a finite list'
                      : kind === 'try'
                        ? 'Recover from a failed path'
                        : kind === 'set'
                          ? 'Store a typed value'
                          : 'Pause before the next step'}
                </small>
              </span>
            </Button>
          ))}
          <Button
            variant="ghost"
            className="workflow-canvas__palette-button"
            aria-label="Condition"
            onClick={() => {
              const next = appendBlock(model, 'do');
              const block = next.blocks.at(-1);
              if (block) block.condition = '${.value}';
              onChange(next);
              setSelectedId(block?.id ?? null);
            }}
          >
            <span className="workflow-canvas__palette-icon">
              <GitBranch className="h-4 w-4" />
            </span>
            <span>
              <b>Condition</b>
              <small>Gate a sequence</small>
            </span>
          </Button>
        </div>
        <p className="workflow-canvas__section-label mt-5">Data</p>
        <div className="workflow-canvas__palette-group">
          {[
            ['String', 'text'],
            ['Boolean', true],
            ['Number', 0],
            ['Null', null],
            ['List', []],
            ['Record', {}],
          ].map(([label, value]) => (
            <Button
              key={label as string}
              variant="ghost"
              className="workflow-canvas__palette-button workflow-canvas__palette-button--compact"
              onClick={() => addDataBlock(value)}
            >
              <span className="workflow-canvas__palette-icon">
                <Variable className="h-4 w-4" />
              </span>
              <span>
                <b>{label as string}</b>
                <small>Set a workflow value</small>
              </span>
            </Button>
          ))}
          <Button
            variant="ghost"
            className="workflow-canvas__palette-button workflow-canvas__palette-button--compact"
            onClick={() => addDataBlock('${.value}')}
          >
            <span className="workflow-canvas__palette-icon">
              <Braces className="h-4 w-4" />
            </span>
            <span>
              <b>Select</b>
              <small>Read a value by path</small>
            </span>
          </Button>
          <Button
            variant="ghost"
            className="workflow-canvas__palette-button workflow-canvas__palette-button--compact"
            onClick={() => addDataBlock('Result: ${.value}')}
          >
            <span className="workflow-canvas__palette-icon">
              <Type className="h-4 w-4" />
            </span>
            <span>
              <b>Template</b>
              <small>Compose text from values</small>
            </span>
          </Button>
          <Button
            variant="ghost"
            className="workflow-canvas__palette-button workflow-canvas__palette-button--compact"
            onClick={() => onChange({ ...model, output: { as: { result: '${.last}' } } })}
          >
            <span className="workflow-canvas__palette-icon">
              <FileText className="h-4 w-4" />
            </span>
            <span>
              <b>Output</b>
              <small>Choose what the workflow returns</small>
            </span>
          </Button>
        </div>
        <p className="workflow-canvas__section-label mt-5">Saved requests</p>
        <ScrollArea className="h-[min(30vh,250px)]">
          {requests.map((request) => (
            <Button
              key={request.id}
              variant="ghost"
              className="workflow-canvas__request-button"
              onClick={() => addRequest(request)}
            >
              <span className="workflow-canvas__request-method">
                {request.workflowProtocol === 'graphql' ? 'GQL' : request.method}
              </span>
              <span className="min-w-0 truncate">{request.path}</span>
            </Button>
          ))}
          {requests.length === 0 && (
            <p className="px-2 py-3 text-xs text-muted-foreground">No saved HTTP requests.</p>
          )}
        </ScrollArea>
      </aside>
      <main className="workflow-canvas__surface min-w-0">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => setSelectedId(node.id)}
          onPaneClick={() => setSelectedId(null)}
          deleteKeyCode={null}
          defaultViewport={model.viewport}
          onMoveEnd={(_, viewport) => {
            if (!hasReceivedInitialMove.current) {
              hasReceivedInitialMove.current = true;
              return;
            }
            if (
              model.viewport?.x === viewport.x &&
              model.viewport.y === viewport.y &&
              model.viewport.zoom === viewport.zoom
            ) {
              return;
            }
            // Panning/zooming is not an edit worth undoing.
            onChange({ ...model, viewport }, { history: false });
          }}
          nodesDraggable
          fitView
          fitViewOptions={{ padding: '8%', maxZoom: 1.15 }}
          proOptions={{ hideAttribution: true }}
          defaultEdgeOptions={{ animated: false }}
        >
          {/* Colours come from the --xy-* theme variables in WorkflowCanvas.css. */}
          <Background gap={24} size={1} />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable />
        </ReactFlow>
      </main>
      <aside className="workflow-canvas__inspector border-l p-4 max-md:max-h-[220px] max-md:border-l-0 max-md:border-t">
        <p className="workflow-canvas__section-label">Inspector</p>
        {selected ? (
          <div className="mt-4 space-y-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full text-destructive"
              onClick={deleteSelected}
              title="Delete block (Delete / Backspace)"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete block
            </Button>
            <div>
              <Label htmlFor="workflow-block-name" className="text-xs">
                Block name
              </Label>
              <Input
                id="workflow-block-name"
                className="mt-1"
                value={selected.name}
                onChange={(event) =>
                  onFieldChange(
                    updateBlock(model, selected.id, (block) => ({
                      ...block,
                      name: event.target.value,
                    }))
                  )
                }
              />
              {selected.kind === 'call' && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {/^[A-Za-z_$][\w$]*$/.test(selected.name)
                    ? `Later steps read the response as \${.${selected.name}.body}.`
                    : 'Later steps can only read this response if the name has just letters, digits and _.'}
                </p>
              )}
            </div>
            {selected.kind !== 'call' && (
              <div>
                <Label htmlFor="workflow-condition" className="text-xs">
                  Run when (optional)
                </Label>
                <Input
                  id="workflow-condition"
                  className="mt-1 font-mono text-xs"
                  placeholder="${.enabled}"
                  value={selected.condition ?? ''}
                  onChange={(event) =>
                    onFieldChange(
                      updateBlock(model, selected.id, (block) => ({
                        ...block,
                        ...(event.target.value
                          ? { condition: event.target.value }
                          : { condition: undefined }),
                      }))
                    )
                  }
                />
              </div>
            )}
            {selected.kind === 'wait' && (
              <div>
                <Label htmlFor="workflow-wait-ms" className="text-xs">
                  Wait (milliseconds)
                </Label>
                <DraftNumberInput
                  id="workflow-wait-ms"
                  min={0}
                  className="mt-1"
                  value={selected.wait?.milliseconds ?? 0}
                  toSaved={wholeNumber(0)}
                  onValueChange={(milliseconds) =>
                    onFieldChange(
                      updateBlock(model, selected.id, (b) => ({ ...b, wait: { milliseconds } }))
                    )
                  }
                />
              </div>
            )}
            {selected.kind === 'set' && (
              <div>
                <Label htmlFor="workflow-set-key" className="text-xs">
                  Store as
                </Label>
                <WorkflowSetKeyInput
                  key={selected.id}
                  id="workflow-set-key"
                  set={selected.set ?? { value: null }}
                  onRename={(set) =>
                    onFieldChange(updateBlock(model, selected.id, (block) => ({ ...block, set })))
                  }
                />
                <p className="mt-2 text-xs text-muted-foreground">
                  Values stay typed. Use advanced JSON to edit object, list, or template contents.
                </p>
              </div>
            )}
            {selected.kind === 'do' && (
              <p className="text-xs text-muted-foreground">
                This sequence contains {selected.children?.length ?? 0} nested blocks. Edit nested
                blocks in Advanced workflow definition.
              </p>
            )}
            {selected.kind === 'for' && (
              <div className="space-y-3">
                <div>
                  <Label htmlFor="workflow-for-source" className="text-xs">
                    Array path
                  </Label>
                  <Input
                    id="workflow-for-source"
                    className="mt-1 font-mono text-xs"
                    value={selected.for?.in ?? '${.value}'}
                    onChange={(event) =>
                      onFieldChange(
                        updateBlock(model, selected.id, (block) => ({
                          ...block,
                          for: { ...(block.for ?? { each: 'item' }), in: event.target.value },
                        }))
                      )
                    }
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label htmlFor="workflow-for-item" className="text-xs">
                      Item name
                    </Label>
                    <Input
                      id="workflow-for-item"
                      className="mt-1 font-mono text-xs"
                      value={selected.for?.each ?? 'item'}
                      onChange={(event) =>
                        onFieldChange(
                          updateBlock(model, selected.id, (block) => ({
                            ...block,
                            for: {
                              ...(block.for ?? { in: '${.value}' }),
                              each: event.target.value,
                            },
                          }))
                        )
                      }
                    />
                  </div>
                  <div>
                    <Label htmlFor="workflow-for-index" className="text-xs">
                      Index name
                    </Label>
                    <Input
                      id="workflow-for-index"
                      className="mt-1 font-mono text-xs"
                      value={selected.for?.at ?? ''}
                      onChange={(event) =>
                        onFieldChange(
                          updateBlock(model, selected.id, (block) => {
                            const { at: _at, ...withoutIndex } = block.for ?? {
                              each: 'item',
                              in: '${.value}',
                            };
                            return {
                              ...block,
                              for: {
                                ...withoutIndex,
                                ...(event.target.value ? { at: event.target.value } : {}),
                              },
                            };
                          })
                        )
                      }
                    />
                  </div>
                </div>
              </div>
            )}
            {selected.kind === 'try' && (
              <p className="text-xs text-muted-foreground">
                Runs the attempt path, then the catch path only when an attempt fails.
              </p>
            )}
            {selected.kind === 'call' && (
              <p className="text-xs text-muted-foreground">
                {selected.method} request bound to{' '}
                {selected.binding?.resourceId ?? 'no saved request'}.
              </p>
            )}
          </div>
        ) : (
          <p className="workflow-canvas__empty-inspector">
            Select a block to edit its properties. The visual path is linear; positions do not
            change execution order.
          </p>
        )}
        <div className="workflow-canvas__advanced-note">
          <Braces className="h-4 w-4" />
          Advanced definition is available as JSON.
        </div>
      </aside>
    </div>
  );
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
