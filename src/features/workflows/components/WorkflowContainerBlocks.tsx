import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/spatial';
import type { WorkflowBlock } from '../lib/owsFlowMapper';
import type { ContainerPath } from '../lib/workflowBlocks';

const describe = (block: WorkflowBlock) =>
  block.kind === 'call' ? `${block.method} ${block.binding?.resourceId}` : block.kind;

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
  return (
    <div className="space-y-2">
      {block.kind === 'try' ? (
        <Segmented<ContainerPath>
          size="sm"
          ariaLabel="Path"
          value={path}
          onChange={onPathChange}
          options={[
            { value: 'children', label: 'Attempt' },
            { value: 'catchChildren', label: 'Recovery' },
          ]}
        />
      ) : (
        <p className="text-xs font-medium">Runs inside</p>
      )}
      <ul className="space-y-1" aria-label={`Blocks inside ${block.name}`}>
        {children.map((child) => (
          <li
            key={child.id}
            className="flex items-center gap-2 rounded-sp-btn border border-sp-line px-2 py-1 text-xs"
          >
            <span className="font-medium">{child.name}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{describe(child)}</span>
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
      <p className="text-xs text-muted-foreground">
        Pick a request, value or wait on the left to add it here. Order and details are edited in
        Advanced workflow definition.
      </p>
    </div>
  );
}
