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
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { owsResourceId } from '@shared/ows/bindings';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { HelpTip, RequestChip } from '@/components/ui/spatial';
import { wholeNumber } from '@/hooks/useNumberDraft';
import { cn } from '@/lib/shared/utils';
import { useCollectionStore } from '@/store/useCollectionStore';
import { isTextEditingTarget, type UndoableUpdate } from '../hooks/useUndoable';
import { flattenRequests } from '../lib/collectionHelpers';
import type { WorkflowBlock, WorkflowFlowModel } from '../lib/owsFlowMapper';
import {
  addInside,
  appendBlock,
  BLOCK_LABELS,
  boundRequestName,
  type ContainerPath,
  containerPaths,
  createBlock,
  removeInside,
} from '../lib/workflowBlocks';
import './WorkflowCanvas.css';
import { WorkflowContainerBlocks } from './WorkflowContainerBlocks';
import { WorkflowSetKeyInput } from './WorkflowSetKeyInput';

interface WorkflowCanvasProps {
  collectionId: string;
  model: WorkflowFlowModel;
  /** `update` tells an undo history how to record the change (coalesce / skip). */
  onChange: (model: WorkflowFlowModel, update?: UndoableUpdate) => void;
}

/** What the "Set value" group of the palette can store; `title` explains the names that need it. */
const SET_VALUES: ReadonlyArray<{ label: string; value: unknown; title?: string }> = [
  { label: 'String', value: 'text' },
  { label: 'Boolean', value: true },
  { label: 'Number', value: 0 },
  { label: 'Null', value: null },
  { label: 'List', value: [] },
  { label: 'Record', value: {} },
  { label: 'Path', value: '${.value}', title: 'Read a value from an earlier step' },
  { label: 'Template', value: 'Result: ${.value}', title: 'Build text from other values' },
];

/** Past this many blocks a graph no longer fits the view, and the overview map helps. */
const MINIMAP_MIN_BLOCKS = 12;

const NAMEABLE = /^[A-Za-z_$][\w$]*$/;

const requestType = (binding: WorkflowBlock['binding']) =>
  binding && 'protocol' in binding ? 'graphql' : 'http';

/** The kind of a block and the one fact that tells it apart from its siblings. */
function nodeLabel(block: WorkflowBlock): { kind: ReactNode; detail: ReactNode } {
  if (block.kind === 'call') {
    return {
      kind: <RequestChip type={requestType(block.binding)} method={block.method ?? 'HTTP'} />,
      detail: block.binding ? boundRequestName(block.binding.resourceId) : 'No request',
    };
  }
  const kind = block.kind === 'do' && block.condition ? 'Condition' : BLOCK_LABELS[block.kind];
  if (block.kind === 'for') {
    return { kind, detail: <code>{block.for?.in ?? 'No array'}</code> };
  }
  if (block.kind === 'do' || block.kind === 'try') {
    const count = block.children?.length ?? 0;
    return { kind, detail: `${count} ${count === 1 ? 'block' : 'blocks'}` };
  }
  return { kind, detail: block.name };
}

function NodeLabel({ kind, detail }: { kind: ReactNode; detail?: ReactNode }) {
  return (
    <span className="workflow-canvas__node-label">
      <span className="shrink-0">{kind}</span>
      {detail && <span className="truncate text-sp-muted">{detail}</span>}
    </span>
  );
}

function PaletteButton({
  children,
  title,
  onClick,
}: {
  children: ReactNode;
  title?: string | undefined;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="w-full justify-start bg-sp-surface font-normal text-sp-text"
      title={title}
      onClick={onClick}
    >
      {children}
    </Button>
  );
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

function PaletteGroup({
  label,
  columns,
  children,
}: {
  label: string;
  /** Two short labels per row. */
  columns?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="mb-2 text-xs font-medium text-sp-muted">
        {label}
      </h3>
      <div className={cn('grid gap-1', columns && 'grid-cols-2')}>{children}</div>
    </section>
  );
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
  const [chosenPath, setChosenPath] = useState<ContainerPath>('children');
  const paths = selected ? containerPaths(selected) : [];
  const insidePath = paths.find(({ path }) => path === chosenPath) ?? paths[0];
  const flow = useReactFlow();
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
      data: { label: <NodeLabel {...nodeLabel(block)} /> },
      selected: block.id === selectedId,
      style: { width: 220 },
    }));
    return [
      {
        id: '__start',
        position: terminalPositions.start,
        data: { label: <NodeLabel kind="Start" /> },
        draggable: false,
        selectable: false,
        className: 'workflow-canvas__node--terminal',
        style: { width: 150 },
      },
      ...blocks,
      {
        id: '__end',
        position: terminalPositions.end,
        data: {
          label: <NodeLabel kind="End" detail={model.output ? 'returns output' : undefined} />,
        },
        draggable: false,
        selectable: false,
        className: 'workflow-canvas__node--terminal',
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

  const addAtEnd = (block: WorkflowBlock) => {
    const next = appendBlock(model, block);
    const added = next.blocks.at(-1);
    onChange(next);
    setSelectedId(block.id);
    // The end of the path is often outside the view.
    if (added) {
      void flow.setCenter(added.position.x + 110, added.position.y, { zoom: flow.getZoom() });
    }
  };
  /** With a loop, sequence or try selected, the block goes into it; else at the end. */
  const add = (block: WorkflowBlock) => {
    if (selected && insidePath) onChange(addInside(model, selected.id, insidePath.path, block));
    else addAtEnd(block);
  };

  const addRequest = (request: (typeof requests)[number]) =>
    add({
      ...createBlock(model, 'call'),
      method: request.method,
      binding: {
        kind: 'saved-request',
        call: 'http',
        ...(request.workflowProtocol === 'graphql' ? { protocol: 'graphql' as const } : {}),
        resourceId: owsResourceId(request.segments),
      },
    });

  return (
    <div className="workflow-canvas grid h-full min-h-[420px] min-w-0 grid-cols-[230px_minmax(0,1fr)_260px] gap-3 max-lg:grid-cols-[190px_minmax(0,1fr)_220px] max-md:grid-cols-1 max-md:grid-rows-[170px_minmax(240px,1fr)_auto]">
      <aside aria-label="Block palette" className="space-y-5 overflow-auto p-1">
        <PaletteGroup label="Add block" columns>
          {(['do', 'for', 'try'] as const).map((kind) => (
            // Containers stay on the path itself, where the graph can show them.
            <PaletteButton key={kind} onClick={() => addAtEnd(createBlock(model, kind))}>
              {BLOCK_LABELS[kind]}
            </PaletteButton>
          ))}
          <PaletteButton
            title="Run a sequence only when a value matches"
            onClick={() => addAtEnd({ ...createBlock(model, 'do'), condition: '${.value}' })}
          >
            Condition
          </PaletteButton>
          <PaletteButton onClick={() => add(createBlock(model, 'wait'))}>
            {BLOCK_LABELS.wait}
          </PaletteButton>
          <PaletteButton
            title="Choose what the workflow returns"
            onClick={() => onChange({ ...model, output: { as: { result: '${.last}' } } })}
          >
            Output
          </PaletteButton>
        </PaletteGroup>
        <PaletteGroup label={BLOCK_LABELS.set} columns>
          {SET_VALUES.map(({ label, value, title }) => (
            <PaletteButton
              key={label}
              title={title}
              onClick={() => add({ ...createBlock(model, 'set'), set: { value } })}
            >
              {label}
            </PaletteButton>
          ))}
        </PaletteGroup>
        <PaletteGroup label="Saved requests">
          {requests.map((request) => (
            <PaletteButton
              key={request.id}
              title={request.path}
              onClick={() => addRequest(request)}
            >
              <RequestChip type={request.workflowProtocol ?? 'http'} method={request.method} />
              <span className="min-w-0 truncate">{request.path}</span>
            </PaletteButton>
          ))}
          {requests.length === 0 && (
            <p className="text-xs text-muted-foreground">No saved HTTP requests.</p>
          )}
        </PaletteGroup>
      </aside>
      <main className="workflow-canvas__surface min-w-0 overflow-hidden rounded-sp-card">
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
          {model.blocks.length > MINIMAP_MIN_BLOCKS && <MiniMap pannable zoomable />}
        </ReactFlow>
      </main>
      <aside aria-label="Block settings" className="overflow-auto p-1 max-md:max-h-[220px]">
        {selected ? (
          <div className="space-y-4">
            <div>
              <div className="flex h-5 items-center gap-1">
                <Label htmlFor="workflow-block-name" className="text-xs">
                  Block name
                </Label>
                {selected.kind === 'call' && NAMEABLE.test(selected.name) && (
                  <HelpTip label="Block name">
                    Later steps read the response as <code>{`\${.${selected.name}.body}`}</code>.
                  </HelpTip>
                )}
              </div>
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
              {selected.kind === 'call' && !NAMEABLE.test(selected.name) && (
                <p role="status" className="mt-2 text-xs text-warning">
                  Later steps cannot read this response. Use only letters, digits and _ in the name.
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
                <div className="flex h-5 items-center gap-1">
                  <Label htmlFor="workflow-set-key" className="text-xs">
                    Store as
                  </Label>
                  <HelpTip label="Store as">
                    Later steps read the value by this name. Edit the value itself in the JSON tab.
                  </HelpTip>
                </div>
                <WorkflowSetKeyInput
                  key={selected.id}
                  id="workflow-set-key"
                  set={selected.set ?? { value: null }}
                  onRename={(set) =>
                    onFieldChange(updateBlock(model, selected.id, (block) => ({ ...block, set })))
                  }
                />
              </div>
            )}
            {insidePath && (
              <WorkflowContainerBlocks
                block={selected}
                path={insidePath.path}
                onPathChange={setChosenPath}
                onRemove={(path, childId) =>
                  onChange(removeInside(model, selected.id, path, childId))
                }
              />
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
            {selected.kind === 'call' && !selected.binding && (
              <p className="text-xs text-warning">
                No saved request is linked. Delete this block and add a saved request.
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full text-destructive"
              onClick={deleteSelected}
              title="Delete block (Delete or Backspace)"
            >
              Delete block
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Select a block to edit it.</p>
        )}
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
