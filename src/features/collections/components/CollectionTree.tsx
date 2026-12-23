import {
  ChevronDown,
  ChevronRight,
  Copy,
  FilePlus,
  Folder,
  FolderPlus,
  MoreVertical,
  Pencil,
  Play,
  Settings2,
  Trash2,
} from 'lucide-react';
import {
  type ComponentType,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type ReactNode,
  type RefObject,
  useMemo,
} from 'react';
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
import { RequestChip, requestChipProps } from '@/components/ui/spatial';
import { handleRenameKeys } from '@/lib/shared/renameKeys';
import { cn } from '@/lib/shared/utils';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { CollectionItem } from '@/types';
import { flatFolders } from '../lib/flatFolders';
import { LazyDropdownButton, useLazyContextMenu } from './lazyRowMenus';

/**
 * Collection tree rows, extracted from the Sidebar monolith so each row is a
 * `memo`-ized component. Volatile state (rename, drop target, collapse,
 * selection) is passed as per-row booleans — a rename keystroke or drop-target
 * change re-renders only the affected rows instead of every row in every
 * collection. The `actions` object is identity-stable (one `useMemo` in the
 * Sidebar), so it never breaks memoization.
 */

/** Stable callback bundle owned by the Sidebar. */
export interface TreeActions {
  openItem: (item: CollectionItem) => void;
  addRequest: (collectionId: string, parentId?: string) => void;
  addFolder: (collectionId: string, parentId?: string) => void;
  duplicateItem: (collectionId: string, item: CollectionItem) => void;
  deleteItem: (collectionId: string, itemId: string) => void;
  /** Bulk-delete every selected item in this collection. */
  deleteSelected: (collectionId: string) => void;
  runFolder: (collectionId: string, folderId: string) => void;
  openFolderSettings: (collectionId: string, item: CollectionItem) => void;
  startRename: (itemId: string, currentName: string) => void;
  commitRename: (collectionId: string, itemId: string) => void;
  cancelRename: () => void;
  setRenameValue: (value: string) => void;
  renameInputRef: RefObject<HTMLInputElement | null>;
  toggleCollapse: (folderId: string) => void;
  /** Cmd/Ctrl-click multi-select toggle. */
  toggleSelect: (collectionId: string, itemId: string) => void;
  /** Shift-click: select every visible item between the last anchor and this one. */
  selectRange: (collectionId: string, itemId: string) => void;
  clearSelection: () => void;
  dragStart: (e: DragEvent, collectionId: string, itemId: string) => void;
  dragEnd: () => void;
  setDropTarget: (id: string | null) => void;
  dropIntoFolder: (e: DragEvent, collectionId: string, folderId: string) => void;
  dropBeforeItem: (e: DragEvent, collectionId: string, beforeId: string) => void;
  moveToFolder: (collectionId: string, itemId: string, folderId: string) => void;
}

/** Volatile tree state, owned by the Sidebar, fanned out per row. */
export interface TreeState {
  renamingItemId: string | null;
  renameValue: string;
  dropTargetId: string | null;
  collapsedFolders: Set<string>;
  /** Saved request open in the active tab: its row reads as "you are here". */
  activeItemId?: string | undefined;
  /** Selection keys are `${collectionId}:${itemId}`. */
  selectedKeys: Set<string>;
}

export const selectionKey = (collectionId: string, itemId: string) => `${collectionId}:${itemId}`;

/** Optional collection-header hooks for the single tree spanning all collections. */
export interface TreeKeyboardExtras {
  collapsedCollections?: Set<string>;
  toggleCollectionCollapse?: (collectionId: string) => void;
  renameCollection?: (collectionId: string) => void;
  deleteCollection?: (collectionId: string) => void;
}

/** Roving tabindex: exactly one row in the tree is in the tab order. */
export function setRovingRow(rows: readonly HTMLElement[], row: HTMLElement | undefined) {
  if (!row) return;
  for (const other of rows) if (other !== row && other.tabIndex !== -1) other.tabIndex = -1;
  row.tabIndex = 0;
}

/**
 * Container-level keyboard navigation for the `role="tree"` element wrapping
 * every collection: ↑/↓/Home/End move focus across visible rows (headers
 * included), → expands, ← collapses, Enter/Space activate, F2 renames and
 * Delete asks to delete (the usual confirm). Rename inputs swallow their own
 * keys.
 */
export function handleTreeKeyDown(
  e: KeyboardEvent<HTMLElement>,
  actions: Pick<TreeActions, 'toggleCollapse' | 'startRename' | 'deleteItem'>,
  collapsedFolders: Set<string>,
  extras: TreeKeyboardExtras = {}
) {
  if (e.target instanceof HTMLInputElement) return; // renaming — leave keys alone
  if (e.defaultPrevented) return; // a menu/popover inside the tree handled it
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-tree-row]'));
  if (rows.length === 0) return;
  const active = document.activeElement as HTMLElement | null;
  const idx = active ? rows.indexOf(active) : -1;
  // Keys from an open dropdown/context menu (React bubbles them out of Radix
  // portals) are not tree navigation: only act when a tree row has focus.
  if (idx === -1) return;
  const id = active?.dataset['itemId'];
  const type = active?.dataset['itemType'];
  const collectionId = active?.dataset['collectionId'];

  const focusRow = (i: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
    setRovingRow(rows, row);
    row?.focus();
  };
  const level = (row: HTMLElement | null | undefined) =>
    Number(row?.getAttribute('aria-level') ?? 0);
  const isCollapsed = () =>
    type === 'collection'
      ? Boolean(id && extras.collapsedCollections?.has(id))
      : Boolean(id && collapsedFolders.has(id));
  const toggle = () => {
    if (!id) return;
    if (type === 'collection') extras.toggleCollectionCollapse?.(id);
    else if (type === 'folder') actions.toggleCollapse(id);
  };

  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault();
      focusRow(idx + 1);
      break;
    case 'ArrowUp':
      e.preventDefault();
      focusRow(idx <= 0 ? 0 : idx - 1);
      break;
    case 'Home':
      e.preventDefault();
      focusRow(0);
      break;
    case 'End':
      e.preventDefault();
      focusRow(rows.length - 1);
      break;
    case 'ArrowRight':
      if ((type === 'folder' || type === 'collection') && isCollapsed()) {
        e.preventDefault();
        toggle();
      } else if (level(rows[idx + 1]) > level(active)) {
        // Already open: on to its first child.
        e.preventDefault();
        focusRow(idx + 1);
      }
      break;
    case 'ArrowLeft':
      if ((type === 'folder' || type === 'collection') && !isCollapsed()) {
        e.preventDefault();
        toggle();
      } else {
        // Nothing to close: up to the parent.
        const parent = rows.findLastIndex((row, i) => i < idx && level(row) < level(active));
        if (parent !== -1) {
          e.preventDefault();
          focusRow(parent);
        }
      }
      break;
    case 'Enter':
    case ' ':
      // Request rows are <button>s — the browser activates them natively.
      if (type === 'folder' || type === 'collection') {
        e.preventDefault();
        toggle();
      }
      break;
    case 'F2':
      if (!id) break;
      e.preventDefault();
      if (type === 'collection') extras.renameCollection?.(id);
      else actions.startRename(id, active?.dataset['itemName'] ?? '');
      break;
    case 'Delete':
      if (!id) break;
      e.preventDefault();
      if (type === 'collection') extras.deleteCollection?.(id);
      else if (collectionId) actions.deleteItem(collectionId, id);
      break;
  }
}

interface RenameInputProps {
  actions: TreeActions;
  collectionId: string;
  itemId: string;
  value: string;
  ariaLabel: string;
}

function RenameInput({ actions, collectionId, itemId, value, ariaLabel }: RenameInputProps) {
  return (
    <input
      ref={actions.renameInputRef}
      value={value}
      onChange={(e) => actions.setRenameValue(e.target.value)}
      onBlur={() => actions.commitRename(collectionId, itemId)}
      onKeyDown={(e) => {
        const row = e.currentTarget.closest<HTMLElement>('[data-tree-row]');
        handleRenameKeys(e, {
          commit: () => actions.commitRename(collectionId, itemId),
          cancel: actions.cancelRename,
          focusTarget: () => row,
        });
      }}
      onClick={(e) => e.stopPropagation()}
      className="min-w-0 flex-1 rounded-sp-chip border border-sp-line-strong bg-sp-field px-1 -ml-1 outline-none focus-visible:ring-1 focus-visible:ring-sp-accent text-sp-11 text-foreground"
      aria-label={ariaLabel}
    />
  );
}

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

const CONTEXT_KIT: MenuKit = {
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

function FolderMenuItems(props: RowMenuItemsProps) {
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

function RequestMenuItems(props: RowMenuItemsProps) {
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
function RowOptionsMenu(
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

interface FolderRowProps {
  collectionId: string;
  item: CollectionItem;
  depth: number;
  isRenaming: boolean;
  renameValue: string;
  isDropTarget: boolean;
  isCollapsed: boolean;
  isSelected: boolean;
  selectedCount: number;
  actions: TreeActions;
}

const FolderRow = memo(function FolderRow({
  collectionId,
  item,
  depth,
  isRenaming,
  renameValue,
  isDropTarget,
  isCollapsed,
  isSelected,
  selectedCount,
  actions,
}: FolderRowProps) {
  const indent = Math.min(depth, 3) * 10;
  const childCount = item.items?.length ?? 0;

  const handleClick = (e: MouseEvent) => {
    e.stopPropagation();
    if (isRenaming) return;
    if (e.shiftKey) {
      actions.selectRange(collectionId, item.id);
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      actions.toggleSelect(collectionId, item.id);
      return;
    }
    actions.clearSelection();
    actions.toggleCollapse(item.id);
  };

  const menuProps = { collectionId, item, isSelected, selectedCount, actions };
  const contextMenu = useLazyContextMenu(() => (
    <FolderMenuItems kit={CONTEXT_KIT} {...menuProps} />
  ));

  return (
    <div
      className="relative group/row"
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 28px' }}
    >
      <div
        {...contextMenu.rowProps}
        data-tree-row
        data-item-id={item.id}
        data-item-type="folder"
        data-item-name={item.name}
        data-collection-id={collectionId}
        tabIndex={-1}
        role="treeitem"
        aria-level={depth + 2}
        aria-expanded={!isCollapsed}
        aria-selected={isSelected}
        draggable={!isRenaming}
        onClick={handleClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            // Handled here — keep the tree container from toggling it again.
            e.stopPropagation();
            if (isRenaming) return;
            actions.clearSelection();
            actions.toggleCollapse(item.id);
          }
        }}
        onDragStart={(e) => actions.dragStart(e, collectionId, item.id)}
        onDragEnd={actions.dragEnd}
        onDragOver={(e) => {
          e.preventDefault();
          // Stop the bubble so the collection root strip's
          // onDragOver doesn't overwrite this row's drop highlight.
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          if (!isDropTarget) actions.setDropTarget(item.id);
        }}
        onDragLeave={() => {
          if (isDropTarget) actions.setDropTarget(null);
        }}
        onDrop={(e) => actions.dropIntoFolder(e, collectionId, item.id)}
        className={cn(
          'group flex items-center gap-1.5 min-w-0 rounded-sp-btn px-1.5 py-1 pointer-coarse:py-2.5 pr-6 pointer-coarse:pr-9 text-sp-11-5 text-muted-foreground hover:bg-sp-hover cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
          isDropTarget && 'ring-1 ring-inset ring-primary bg-primary/5',
          isSelected && 'bg-primary/10 text-foreground'
        )}
        style={{ ...contextMenu.rowStyle, marginLeft: indent }}
      >
        {isCollapsed ? (
          <ChevronRight className="h-3 w-3 shrink-0 text-sp-muted" />
        ) : (
          <ChevronDown className="h-3 w-3 shrink-0 text-sp-muted" />
        )}
        <Folder className="h-3 w-3 shrink-0 text-primary/60" />
        {isRenaming ? (
          <RenameInput
            actions={actions}
            collectionId={collectionId}
            itemId={item.id}
            value={renameValue}
            ariaLabel="Rename folder"
          />
        ) : (
          <>
            <span className="truncate">{item.name}</span>
            {isCollapsed && childCount > 0 && (
              <span className="ml-auto shrink-0 text-sp-11 tabular-nums text-sp-dim">
                {childCount}
              </span>
            )}
          </>
        )}
      </div>
      {contextMenu.menu}
      <RowOptionsMenu {...menuProps} menuItems={FolderMenuItems} />
    </div>
  );
});

// Combines the sub-menu trigger + content so it can return null when the
// collection has no folders, avoiding a dead-end "Move to folder" option.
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

  if (folders.length === 0) return null;

  return (
    <kit.Sub>
      <kit.SubTrigger className="text-xs">
        <Folder className="mr-2 h-3.5 w-3.5" />
        Move to folder
      </kit.SubTrigger>
      <kit.SubContent>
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

interface RequestRowProps {
  collectionId: string;
  item: CollectionItem;
  depth: number;
  isRenaming: boolean;
  renameValue: string;
  isDropTarget: boolean;
  isActive: boolean;
  isSelected: boolean;
  selectedCount: number;
  actions: TreeActions;
}

const RequestRow = memo(function RequestRow({
  collectionId,
  item,
  depth,
  isRenaming,
  renameValue,
  isDropTarget,
  isActive,
  isSelected,
  selectedCount,
  actions,
}: RequestRowProps) {
  const indent = Math.min(depth, 3) * 10;
  const request = item.request;

  const handleClick = (e: MouseEvent) => {
    e.stopPropagation();
    if (isRenaming) return;
    if (e.shiftKey) {
      actions.selectRange(collectionId, item.id);
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      actions.toggleSelect(collectionId, item.id);
      return;
    }
    actions.clearSelection();
    actions.openItem(item);
  };

  const menuProps = { collectionId, item, isSelected, selectedCount, actions };
  const contextMenu = useLazyContextMenu(() => (
    <RequestMenuItems kit={CONTEXT_KIT} {...menuProps} />
  ));

  return (
    <div
      className="relative group/row"
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 28px' }}
    >
      <button
        type="button"
        {...contextMenu.rowProps}
        data-tree-row
        data-item-id={item.id}
        data-item-type="request"
        data-item-name={item.name}
        data-collection-id={collectionId}
        tabIndex={-1}
        role="treeitem"
        aria-level={depth + 2}
        aria-selected={isSelected}
        aria-current={isActive || undefined}
        draggable={!isRenaming}
        onDragStart={(e) => actions.dragStart(e, collectionId, item.id)}
        onDragEnd={actions.dragEnd}
        onDragOver={(e) => {
          e.preventDefault();
          // Stop the bubble so the collection root strip's onDragOver
          // doesn't overwrite this row's drop highlight.
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          if (!isDropTarget) actions.setDropTarget(item.id);
        }}
        onDragLeave={() => {
          if (isDropTarget) actions.setDropTarget(null);
        }}
        onDrop={(e) => actions.dropBeforeItem(e, collectionId, item.id)}
        className={cn(
          'flex items-center gap-1.5 rounded-sp-btn px-1.5 py-1 pr-6 pointer-coarse:py-2.5 pointer-coarse:pr-9 text-left text-sp-11-5 hover:bg-sp-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring cursor-grab active:cursor-grabbing',
          isDropTarget && 'border-t-2 border-primary',
          isActive && 'bg-sp-active font-medium',
          isSelected && 'bg-primary/10'
        )}
        // Explicit width: the row's paint containment would clip a full-width,
        // indented button and square off its right corners.
        style={{
          ...contextMenu.rowStyle,
          marginLeft: indent,
          width: `calc(100% - ${indent}px)`,
        }}
        onClick={handleClick}
      >
        <RequestChip {...requestChipProps(request)} />
        {isRenaming ? (
          <RenameInput
            actions={actions}
            collectionId={collectionId}
            itemId={item.id}
            value={renameValue}
            ariaLabel="Rename request"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-foreground">{item.name}</span>
        )}
      </button>
      {contextMenu.menu}
      <RowOptionsMenu {...menuProps} menuItems={RequestMenuItems} />
    </div>
  );
});

interface CollectionTreeItemsProps {
  collectionId: string;
  items: CollectionItem[];
  depth?: number;
  state: TreeState;
  actions: TreeActions;
}

/**
 * Recursive renderer for one collection's items. The list re-renders on any
 * volatile-state change, but each row is memoized on its own booleans —
 * unaffected rows skip their render entirely.
 */
export function CollectionTreeItems({
  collectionId,
  items,
  depth = 0,
  state,
  actions,
}: CollectionTreeItemsProps) {
  // Selection count within this collection (cheap: selection sets are tiny).
  const prefix = `${collectionId}:`;
  let selectedCount = 0;
  for (const key of state.selectedKeys) {
    if (key.startsWith(prefix)) selectedCount++;
  }

  return (
    <>
      {items.map((item) => {
        const isRenaming = item.id === state.renamingItemId;
        const common = {
          collectionId,
          item,
          depth,
          isRenaming,
          renameValue: isRenaming ? state.renameValue : '',
          isDropTarget: item.id === state.dropTargetId,
          isSelected: state.selectedKeys.has(selectionKey(collectionId, item.id)),
          selectedCount,
          actions,
        };

        if (item.type === 'folder') {
          const isCollapsed = state.collapsedFolders.has(item.id);
          return (
            <div key={item.id} className="space-y-0.5">
              <FolderRow {...common} isCollapsed={isCollapsed} />
              {!isCollapsed && item.items && item.items.length > 0 && (
                <div role="group" aria-label={`${item.name} items`} className="space-y-0.5">
                  <CollectionTreeItems
                    collectionId={collectionId}
                    items={item.items}
                    depth={depth + 1}
                    state={state}
                    actions={actions}
                  />
                </div>
              )}
            </div>
          );
        }

        return <RequestRow key={item.id} {...common} isActive={item.id === state.activeItemId} />;
      })}
    </>
  );
}
