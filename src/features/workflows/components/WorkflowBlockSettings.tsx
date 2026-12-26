import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { HelpTip } from '@/components/ui/spatial';
import { wholeNumber } from '@/hooks/useNumberDraft';
import type { WorkflowBlock } from '../lib/owsFlowMapper';
import type { ContainerPath } from '../lib/workflowBlocks';
import { WorkflowContainerBlocks } from './WorkflowContainerBlocks';
import { WorkflowSetKeyInput } from './WorkflowSetKeyInput';

const NAMEABLE = /^[A-Za-z_$][\w$]*$/;

/** The settings of the block selected on the canvas, beside it. */
export function WorkflowBlockSettings({
  block: selected,
  insidePath,
  onInsidePathChange,
  onEdit,
  onRemoveInside,
  onDelete,
}: {
  block: WorkflowBlock;
  /** The path new blocks go into, for a block that holds others. */
  insidePath: ContainerPath | undefined;
  onInsidePathChange: (path: ContainerPath) => void;
  onEdit: (update: (block: WorkflowBlock) => WorkflowBlock) => void;
  onRemoveInside: (path: ContainerPath, childId: string) => void;
  onDelete: () => void;
}) {
  return (
    <aside aria-label="Block settings" className="overflow-auto p-1 max-md:max-h-[220px]">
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
              onEdit((block) => ({
                ...block,
                name: event.target.value,
              }))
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
                onEdit((block) => ({
                  ...block,
                  ...(event.target.value
                    ? { condition: event.target.value }
                    : { condition: undefined }),
                }))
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
              onValueChange={(milliseconds) => onEdit((b) => ({ ...b, wait: { milliseconds } }))}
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
              onRename={(set) => onEdit((block) => ({ ...block, set }))}
            />
          </div>
        )}
        {insidePath && (
          <WorkflowContainerBlocks
            block={selected}
            path={insidePath}
            onPathChange={onInsidePathChange}
            onRemove={onRemoveInside}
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
                  onEdit((block) => ({
                    ...block,
                    for: { ...(block.for ?? { each: 'item' }), in: event.target.value },
                  }))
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
                    onEdit((block) => ({
                      ...block,
                      for: {
                        ...(block.for ?? { in: '${.value}' }),
                        each: event.target.value,
                      },
                    }))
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
                    onEdit((block) => {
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
          onClick={onDelete}
          title="Delete block (Delete or Backspace)"
        >
          Delete block
        </Button>
      </div>
    </aside>
  );
}
