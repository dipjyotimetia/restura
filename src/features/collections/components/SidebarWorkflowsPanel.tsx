import { TabsContent } from '@/components/ui/tabs';
import { SidebarEmptyState } from './SidebarEmptyState';
import { WorkflowGroups } from './sidebarLazyDialogs';
import type { WorkflowGroupsProps } from './WorkflowGroups';

interface SidebarWorkflowsPanelProps extends WorkflowGroupsProps {
  /** Starts a new collection from the empty state (workflows need one). */
  onNewCollection?: () => void;
  /** The list is narrowed by the search box, so an empty one means "no match". */
  isSearching: boolean;
}

export function SidebarWorkflowsPanel({
  onNewCollection,
  collections,
  isSearching,
  ...groups
}: SidebarWorkflowsPanelProps) {
  return (
    <TabsContent value="workflows" className="flex-1 overflow-auto px-1 pt-2 pb-1 mt-0">
      {collections.length === 0 ? (
        <SidebarEmptyState
          title={isSearching ? 'No matching workflows' : 'Workflows are kept in a collection.'}
          {...(!isSearching &&
            onNewCollection && {
              action: { label: 'New collection', onClick: onNewCollection },
            })}
        />
      ) : (
        <WorkflowGroups collections={collections} {...groups} />
      )}
    </TabsContent>
  );
}
