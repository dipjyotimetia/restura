import { ChevronDown, ChevronRight } from 'lucide-react';
import { WorkflowManager } from '@/features/workflows/components/WorkflowManager';
import type { OwsStoredWorkflow } from '@/store/useWorkflowStore';
import type { Collection } from '@/types';

export interface WorkflowGroupsProps {
  collections: Collection[];
  collapsedGroups: Set<string>;
  onRunWorkflow: (workflow: OwsStoredWorkflow) => void;
  onSelectWorkflow: (workflow: OwsStoredWorkflow) => void;
  onToggleGroup: (collectionId: string) => void;
}

/** The workflows of each collection. Loaded as one, so a heading never shows before its list. */
export function WorkflowGroups({
  collections,
  collapsedGroups,
  onRunWorkflow,
  onSelectWorkflow,
  onToggleGroup,
}: WorkflowGroupsProps) {
  return (
    <div className="space-y-4">
      {collections.map((collection) => {
        const isGroupCollapsed = collapsedGroups.has(collection.id);
        return (
          <div key={collection.id}>
            <button
              type="button"
              aria-expanded={!isGroupCollapsed}
              aria-label={`${isGroupCollapsed ? 'Expand' : 'Collapse'} workflows for ${collection.name}`}
              onClick={() => onToggleGroup(collection.id)}
              className="flex w-full items-center gap-1.5 mb-2 px-1 rounded-sp-btn text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {isGroupCollapsed ? (
                <ChevronRight className="h-3 w-3 shrink-0 text-sp-muted" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0 text-sp-muted" aria-hidden="true" />
              )}
              <span className="truncate">{collection.name}</span>
            </button>
            {!isGroupCollapsed && (
              <WorkflowManager
                collectionId={collection.id}
                onSelectWorkflow={onSelectWorkflow}
                onRunWorkflow={onRunWorkflow}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
