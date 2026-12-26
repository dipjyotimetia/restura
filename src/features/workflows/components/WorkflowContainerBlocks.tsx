import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HelpTip, Segmented } from '@/components/ui/spatial';
import type { WorkflowBlock } from '../lib/owsFlowMapper';
import {
  BLOCK_LABELS,
  boundRequestName,
  boundRequestPath,
  type ContainerPath,
  containerPaths,
} from '../lib/workflowBlocks';

const describe = (block: WorkflowBlock) =>
  block.kind === 'call'
    ? `${block.method} ${boundRequestName(block.binding?.resourceId ?? '')}`
    : BLOCK_LABELS[block.kind];

/** What runs inside a loop, sequence or try, and which path new blocks go into. */
export function WorkflowContainerBlocks({
  block,
  path,
  onPathChange,
  onRemove,
}: {
  block: WorkflowBlock;
  path: ContainerPath;
  onPathChange: (path: ContainerPath) => void;
  onRemove: (path: ContainerPath, childId: string) => void;
}) {
  const children = block[path] ?? [];
  const paths = containerPaths(block);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        {paths.length > 1 ? (
          <Segmented<ContainerPath>
            size="sm"
            ariaLabel="Path"
            value={path}
            onChange={onPathChange}
            options={paths.map((option) => ({ value: option.path, label: option.label }))}
          />
        ) : (
          <p className="text-xs font-medium">{paths[0]?.label}</p>
        )}
        <HelpTip label="the blocks inside">
          Reorder or edit these blocks in the JSON tab. To add a block after {block.name} instead,
          click the empty canvas first.
        </HelpTip>
      </div>
      <ul className="space-y-1" aria-label={`Blocks inside ${block.name}`}>
        {children.map((child) => (
          <li
            key={child.id}
            className="flex min-h-7 items-center gap-2 rounded-sp-btn bg-sp-surface-lo pl-2 text-xs"
          >
            <span className="font-medium">{child.name}</span>
            <span
              className="min-w-0 flex-1 truncate text-muted-foreground"
              title={child.binding && boundRequestPath(child.binding.resourceId)}
            >
              {describe(child)}
            </span>
            {/* A path cannot be empty. */}
            {children.length > 1 && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${child.name}`}
                onClick={() => onRemove(path, child.id)}
              >
                <X className="h-3 w-3" />
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p role="status" className="text-xs text-muted-foreground">
        New requests, values and waits go here.
      </p>
    </div>
  );
}
