import {
  Copy,
  CornerLeftUp,
  FilePlus,
  Folder,
  FolderPlus,
  MoreVertical,
  Pencil,
  Play,
  Settings2,
  Trash2,
} from 'lucide-react';
import { type ComponentType, type CSSProperties, type ReactNode, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { CollectionItem } from '@/types';
import { flatFolders } from '../lib/flatFolders';
import type { TreeActions } from './CollectionTree';
import { LazyDropdownButton } from './lazyRowMenus';

/**
 * The row menus render in two hosts — right-click (ContextMenu) and the
 * hover three-dots button (DropdownMenu). Radix's two families share the
 * same item/separator/sub APIs, so the item lists are written once against
 * this kit and instantiated with either component set. Slots are typed
 * against the minimal prop contract both families satisfy, keeping the
 * shared item lists type-checked.
 */
interface MenuSlotProps {
  className?: string;
  style?: CSSProperties;
  onClick?: () => void;
  children?: ReactNode;
}

interface MenuKit {
  Item: ComponentType<MenuSlotProps>;
  Separator: ComponentType<{ className?: string }>;
  Sub: ComponentType<{ children?: ReactNode }>;
  SubTrigger: ComponentType<MenuSlotProps>;
  SubContent: ComponentType<{ children?: ReactNode }>;
}

export const CONTEXT_KIT: MenuKit = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
};

const DROPDOWN_KIT: MenuKit = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
};

interface RowMenuItemsProps {
  kit: MenuKit;
  collectionId: string;
  item: CollectionItem;
  isSelected: boolean;
  selectedCount: number;
  actions: TreeActions;
}

function DeleteMenuItem({
  kit,
  collectionId,
  item,
  isSelected,
  selectedCount,
  actions,
}: RowMenuItemsProps) {
  const multi = isSelected && selectedCount > 1;
  return (
    <kit.Item
      className="text-destructive focus:text-destructive text-xs"
      onClick={() =>
        multi ? actions.deleteSelected(collectionId) : actions.deleteItem(collectionId, item.id)
      }
    >
      <Trash2 className="mr-2 h-3.5 w-3.5" />
      {multi ? `Delete selected (${selectedCount})` : 'Delete'}
    </kit.Item>
  );
}

export function FolderMenuItems(props: RowMenuItemsProps) {
  const { kit, collectionId, item, actions } = props;
  return (
    <>
      <kit.Item className="text-xs" onClick={() => actions.runFolder(collectionId, item.id)}>
        <Play className="mr-2 h-3.5 w-3.5" />
        Run folder
      </kit.Item>
      <kit.Separator />
      <kit.Item className="text-xs" onClick={() => actions.addRequest(collectionId, item.id)}>
        <FilePlus className="mr-2 h-3.5 w-3.5" />
        New request
      </kit.Item>
      <kit.Item className="text-xs" onClick={() => actions.addFolder(collectionId, item.id)}>
        <FolderPlus className="mr-2 h-3.5 w-3.5" />
        New subfolder
      </kit.Item>
      <kit.Item className="text-xs" onClick={() => actions.startRename(item.id, item.name)}>
        <Pencil className="mr-2 h-3.5 w-3.5" />
        Rename
      </kit.Item>
      <kit.Item className="text-xs" onClick={() => actions.openFolderSettings(collectionId, item)}>
        <Settings2 className="mr-2 h-3.5 w-3.5" />
        Folder settings
      </kit.Item>
      <kit.Separator />
      <DeleteMenuItem {...props} />
    </>
  );
}

export function RequestMenuItems(props: RowMenuItemsProps) {
  const { kit, collectionId, item, actions } = props;
  return (
    <>
      <kit.Item className="text-xs" onClick={() => actions.startRename(item.id, item.name)}>
        <Pencil className="mr-2 h-3.5 w-3.5" />
        Rename
      </kit.Item>
      <kit.Item className="text-xs" onClick={() => actions.duplicateItem(collectionId, item)}>
        <Copy className="mr-2 h-3.5 w-3.5" />
        Duplicate
      </kit.Item>
      <MoveToFolderMenu kit={kit} collectionId={collectionId} itemId={item.id} actions={actions} />
      <kit.Separator />
      <DeleteMenuItem {...props} />
    </>
  );
}

/** Hover-revealed three-dots button that opens the row's actions menu. */
export function RowOptionsMenu(
  props: Omit<RowMenuItemsProps, 'kit'> & { menuItems: ComponentType<RowMenuItemsProps> }
) {
  const { menuItems: MenuItems, ...itemProps } = props;
  return (
    <LazyDropdownButton
      variant="ghost"
      size="icon"
      className="absolute right-0.5 top-1/2 size-5 -translate-y-1/2 opacity-0 pointer-coarse:size-8 pointer-coarse:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
      aria-label={`${props.item.type === 'folder' ? 'Folder' : 'Request'} options`}
      renderItems={() => <MenuItems {...itemProps} kit={DROPDOWN_KIT} />}
    >
      <MoreVertical className="h-3 w-3" />
    </LazyDropdownButton>
  );
}

// Null when there is nowhere to go: a collection without folders. The collection
// itself is the way out of a folder.
function MoveToFolderMenu({
  kit,
  collectionId,
  itemId,
  actions,
}: {
  kit: MenuKit;
  collectionId: string;
  itemId: string;
  actions: TreeActions;
}) {
  // useShallow returns the same array reference when contents are shallowly
  // equal, preventing the useSyncExternalStore "snapshot not cached" error
  // that arises when the selector returns a new array on every call.
  const collectionItems = useCollectionStore(
    useShallow((s) => s.collections.find((c) => c.id === collectionId)?.items ?? [])
  );
  const folders = useMemo(() => flatFolders(collectionItems), [collectionItems]);

  const inFolder = !collectionItems.some((item) => item.id === itemId);

  if (folders.length === 0) return null;

  return (
    <kit.Sub>
      <kit.SubTrigger className="text-xs">
        <Folder className="mr-2 h-3.5 w-3.5" />
        Move to folder
      </kit.SubTrigger>
      <kit.SubContent>
        {inFolder && (
          <>
            <kit.Item
              className="text-xs"
              onClick={() => actions.moveToFolder(collectionId, itemId, undefined)}
            >
              <CornerLeftUp className="mr-2 h-3.5 w-3.5 shrink-0" />
              Out of all folders
            </kit.Item>
            <kit.Separator />
          </>
        )}
        {folders.map(({ id, name, depth }) => (
          <kit.Item
            key={id}
            className="text-xs"
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={() => actions.moveToFolder(collectionId, itemId, id)}
          >
            <Folder className="mr-2 h-3.5 w-3.5 shrink-0" />
            {name}
          </kit.Item>
        ))}
      </kit.SubContent>
    </kit.Sub>
  );
}
