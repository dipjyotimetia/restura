import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  HardDrive,
  MoreVertical,
  Pencil,
  Play,
  Settings2,
  Square,
  Trash2,
} from 'lucide-react';
import { type DragEvent, type RefObject, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Stagger, StaggerItem } from '@/components/ui/motion';
import { TabsContent } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ShareCollectionMenuItem } from '@/features/share/components/ShareLinkEntryPoints';
import { BucketSyncMenuItem, PullFromBucketButton } from '@/features/sync/BucketSyncMenu';
import { S3SyncDialogHost } from '@/features/sync/S3SyncDialogHost';
import { getPlatform } from '@/lib/shared/platform';
import { handleRenameKeys } from '@/lib/shared/renameKeys';
import { cn } from '@/lib/shared/utils';
import type { Collection, MockServerStatus } from '@/types';
import { useRevealActiveCollection } from '../hooks/useRevealActiveCollection';
import { addSampleCollection } from '../lib/addSampleCollection';
import { countRequests } from '../lib/countRequests';
import { collapseAllTree, expandAllTree } from '../lib/treeEvents';
import {
  CollectionTreeItems,
  handleTreeKeyDown,
  setRovingRow,
  type TreeActions,
  type TreeState,
} from './CollectionTree';
import { CollectionWorkspaceActions } from './CollectionWorkspaceActions';
import { EXPORT_MENU_ITEMS, type ExportFormat } from './exportMenuItems';
import { FileStatusBadge } from './FileStatusBadge';
import { SidebarEmptyState } from './SidebarEmptyState';
import { UnreadableFilesNotice } from './UnreadableFilesNotice';

export type { ExportFormat } from './exportMenuItems';

interface SidebarCollectionsPanelProps {
  /** Offer "Try sample collection" in the empty state (default true). */
  offerSample?: boolean;
  collections: Collection[];
  /** Search matches left out of `collections`. */
  hiddenResults?: number;
  collapsedCollections: Set<string>;
  collapsedFolders: Set<string>;
  dropTargetId: string | null;
  hasDraggedItem: () => boolean;
  isElectron: boolean;
  isFileCollection: (collectionId: string) => boolean;
  mockStatus: MockServerStatus;
  renamingCollectionId: string | null;
  collectionRenameValue: string;
  collectionRenameRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  staggerInitial: false | 'hidden';
  treeActions: TreeActions;
  treeState: TreeState;
  onAddFolder: (collectionId: string) => void;
  onAddRequest: (collectionId: string) => void;
  onCloneWorkspace: () => void;
  onCollectionDragOver: (collectionId: string) => void;
  onConfirmCollectionRename: () => void;
  onDeleteCollection: (collectionId: string) => void;
  onDropToRoot: (event: DragEvent, collectionId: string) => void;
  onDuplicateCollection: (collectionId: string) => void;
  onExportCollection: (collectionId: string, format: ExportFormat) => void;
  onGit: (collection: Collection) => void;
  onOpenFromFolder: () => void;
  onOpenInExplorer: (collectionId: string) => void;
  onOpenSettings: (collection: Collection) => void;
  onOpenDocs: (collection: Collection) => void;
  onRunCollection: (collectionId: string) => void;
  onSaveToFiles: (collectionId: string) => void;
  onSetCollectionRenameValue: (value: string) => void;
  onStartCollectionRename: (collectionId: string, name: string) => void;
  onSyncCollection: (collectionId: string) => void;
  onToggleCollectionCollapse: (collectionId: string) => void;
  onToggleMock: (collectionId: string) => void;
  onNewCollection: () => void;
  /** Opens the Import dialog (Postman, Insomnia, OpenCollection, …). */
  onOpenImport?: (() => void) | undefined;
  onCancelCollectionRename: () => void;
  onSetDropTarget: (id: string | null) => void;
}

function makeCollectionTabStop(row: HTMLElement): void {
  const tree = row.closest('[role="tree"]');
  if (!tree) return;
  setRovingRow(Array.from(tree.querySelectorAll<HTMLElement>('[data-tree-row]')), row);
}

export function SidebarCollectionsPanel({
  offerSample = true,
  collections,
  hiddenResults = 0,
  collapsedCollections,
  collapsedFolders,
  dropTargetId,
  hasDraggedItem,
  isElectron,
  isFileCollection,
  mockStatus,
  renamingCollectionId,
  collectionRenameValue,
  collectionRenameRef,
  searchQuery,
  staggerInitial,
  treeActions,
  treeState,
  onAddFolder,
  onAddRequest,
  onCloneWorkspace,
  onCollectionDragOver,
  onConfirmCollectionRename,
  onDeleteCollection,
  onDropToRoot,
  onDuplicateCollection,
  onExportCollection,
  onGit,
  onOpenFromFolder,
  onOpenInExplorer,
  onOpenSettings,
  onOpenDocs,
  onRunCollection,
  onSaveToFiles,
  onSetCollectionRenameValue,
  onStartCollectionRename,
  onSyncCollection,
  onToggleCollectionCollapse,
  onToggleMock,
  onNewCollection,
  onOpenImport,
  onCancelCollectionRename,
  onSetDropTarget,
}: SidebarCollectionsPanelProps) {
  // Roving tabindex: rows render tabIndex=-1; keep exactly one row (the last
  // focused, else the first) in the tab order as the tree changes.
  const treeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tree = treeRef.current;
    if (!tree) return;
    const rows = Array.from(tree.querySelectorAll<HTMLElement>('[data-tree-row]'));
    if (!rows.some((row) => row.tabIndex === 0)) setRovingRow(rows, rows[0]);
  });
  useRevealActiveCollection(treeRef, makeCollectionTabStop);
  return (
    <TabsContent
      value="collections"
      className="flex-1 overflow-auto px-0.5 pt-1.5 pb-1 mt-0 min-h-0"
    >
      <div className="flex flex-col gap-1.5">
        {/* A narrow sidebar puts the icon buttons on a second row instead of cutting the label. */}
        <div className="flex flex-wrap items-center">
          <Button
            onClick={onNewCollection}
            variant="ghost"
            size="sm"
            className="flex-auto justify-start h-7 px-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <FolderPlus className="h-3.5 w-3.5" /> New collection
          </Button>
          <div className="flex items-center">
            {onOpenImport && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={onOpenImport}
                    aria-label="Import collection"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  Import collection (Postman / Insomnia / OpenCollection)
                </TooltipContent>
              </Tooltip>
            )}
            {collections.length > 0 && (
              <>
                <Button
                  onClick={expandAllTree}
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-foreground"
                  aria-label="Expand all"
                  title="Expand all"
                >
                  <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
                <Button
                  onClick={collapseAllTree}
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-foreground"
                  aria-label="Collapse all"
                  title="Collapse all"
                >
                  <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </>
            )}
            {isElectron && (
              <CollectionWorkspaceActions onOpen={onOpenFromFolder} onClone={onCloneWorkspace} />
            )}
            <PullFromBucketButton />
          </div>
        </div>
        <S3SyncDialogHost />

        {collections.length === 0 ? (
          <SidebarEmptyState
            icon={FolderPlus}
            title={searchQuery ? 'No collections found' : 'No collections yet'}
            hint={
              searchQuery
                ? 'Try a different search term'
                : 'Use New collection above, import from Postman or cURL, or start from a sample'
            }
            {...(!searchQuery &&
              offerSample && {
                action: { label: 'Try sample collection', onClick: addSampleCollection },
              })}
          />
        ) : (
          <Stagger
            ref={treeRef}
            role="tree"
            aria-label="Collections"
            aria-multiselectable="true"
            className="flex flex-col"
            initial={staggerInitial}
            onKeyDown={(event: React.KeyboardEvent<HTMLElement>) =>
              handleTreeKeyDown(event, treeActions, collapsedFolders, {
                collapsedCollections,
                toggleCollectionCollapse: onToggleCollectionCollapse,
                renameCollection: (collectionId) => {
                  const target = collections.find((c) => c.id === collectionId);
                  if (target) onStartCollectionRename(target.id, target.name);
                },
                deleteCollection: onDeleteCollection,
              })
            }
            onFocus={(event: React.FocusEvent<HTMLElement>) => {
              const row = (event.target as HTMLElement).closest<HTMLElement>('[data-tree-row]');
              if (row && treeRef.current) {
                setRovingRow(
                  Array.from(treeRef.current.querySelectorAll<HTMLElement>('[data-tree-row]')),
                  row
                );
              }
            }}
          >
            {collections.map((collection) => {
              const isCollectionCollapsed = collapsedCollections.has(collection.id);
              const toggleHeader = () => {
                if (renamingCollectionId !== collection.id)
                  onToggleCollectionCollapse(collection.id);
              };
              return (
                <StaggerItem key={collection.id} className="group mb-1.5 last:mb-0">
                  {/* drag affordance only; its child owns keyboard interaction */}
                  <div
                    className="flex items-center gap-2 rounded-sp-btn py-0.5 pl-1.5 pr-0.5 hover:bg-sp-hover transition-colors"
                    onDragOver={() => onCollectionDragOver(collection.id)}
                  >
                    <div
                      data-tree-row
                      data-item-id={collection.id}
                      data-item-type="collection"
                      role="treeitem"
                      aria-level={1}
                      aria-selected={false}
                      tabIndex={-1}
                      aria-expanded={!isCollectionCollapsed}
                      onClick={toggleHeader}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          event.stopPropagation();
                          toggleHeader();
                        }
                      }}
                      className="flex-1 flex items-center gap-2 min-w-0 cursor-pointer rounded-sp-chip py-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      {isCollectionCollapsed ? (
                        <ChevronRight className="h-3 w-3 text-sp-muted shrink-0" />
                      ) : (
                        <ChevronDown className="h-3 w-3 text-sp-muted shrink-0" />
                      )}
                      <Folder className="h-3.5 w-3.5 text-sp-muted shrink-0" />
                      <div className="min-w-0 flex-1 flex items-center gap-1.5">
                        {renamingCollectionId === collection.id ? (
                          <input
                            ref={collectionRenameRef}
                            value={collectionRenameValue}
                            onChange={(event) => onSetCollectionRenameValue(event.target.value)}
                            onBlur={onConfirmCollectionRename}
                            onKeyDown={(e) => {
                              const row = e.currentTarget.closest<HTMLElement>('[data-tree-row]');
                              handleRenameKeys(e, {
                                commit: onConfirmCollectionRename,
                                cancel: onCancelCollectionRename,
                                focusTarget: () => row,
                              });
                            }}
                            onClick={(event) => event.stopPropagation()}
                            className="min-w-0 flex-1 rounded-sp-chip border border-sp-line-strong bg-sp-field px-1 -ml-1 outline-none focus-visible:ring-1 focus-visible:ring-sp-accent text-xs font-medium text-foreground"
                            aria-label="Rename collection"
                          />
                        ) : (
                          <span className="text-xs font-medium truncate">{collection.name}</span>
                        )}
                        <FileStatusBadge collectionId={collection.id} />
                        <span className="ml-auto shrink-0 text-sp-11 tabular-nums text-sp-dim">
                          {countRequests(collection.items)}
                        </span>
                      </div>
                    </div>
                    <CollectionMenu
                      collection={collection}
                      isElectron={isElectron}
                      isFileCollection={isFileCollection(collection.id)}
                      isMockRunning={
                        mockStatus.running && mockStatus.collectionId === collection.id
                      }
                      onAddFolder={onAddFolder}
                      onAddRequest={onAddRequest}
                      onDelete={onDeleteCollection}
                      onDuplicate={onDuplicateCollection}
                      onExport={onExportCollection}
                      onGit={onGit}
                      onOpenDocs={onOpenDocs}
                      onOpenInExplorer={onOpenInExplorer}
                      onOpenSettings={onOpenSettings}
                      onRun={onRunCollection}
                      onSaveToFiles={onSaveToFiles}
                      onStartRename={onStartCollectionRename}
                      onSync={onSyncCollection}
                      onToggleMock={onToggleMock}
                    />
                  </div>
                  <UnreadableFilesNotice collectionId={collection.id} />
                  {!isCollectionCollapsed && (
                    <div
                      role="group"
                      aria-label={`${collection.name} items`}
                      className={cn(
                        'pl-3 py-0.5',
                        dropTargetId === `root:${collection.id}` &&
                          'bg-primary/5 ring-1 ring-inset ring-primary rounded-sp-btn'
                      )}
                      onDragOver={(event) => {
                        if (!hasDraggedItem()) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        onSetDropTarget(`root:${collection.id}`);
                      }}
                      onDragLeave={() =>
                        onSetDropTarget(
                          dropTargetId === `root:${collection.id}` ? null : dropTargetId
                        )
                      }
                      onDrop={(event) => onDropToRoot(event, collection.id)}
                    >
                      {collection.items.length > 0 ? (
                        <div className="space-y-0.5">
                          <CollectionTreeItems
                            collectionId={collection.id}
                            items={collection.items}
                            state={treeState}
                            actions={treeActions}
                          />
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 py-1">
                          <button
                            type="button"
                            onClick={() => onAddRequest(collection.id)}
                            className="inline-flex items-center gap-1 rounded-sp-btn px-2 py-1 text-sp-11 text-muted-foreground hover:bg-sp-hover hover:text-foreground transition-colors"
                          >
                            <FilePlus className="h-3 w-3" /> Add request
                          </button>
                          <button
                            type="button"
                            onClick={() => onAddFolder(collection.id)}
                            className="inline-flex items-center gap-1 rounded-sp-btn px-2 py-1 text-sp-11 text-muted-foreground hover:bg-sp-hover hover:text-foreground transition-colors"
                          >
                            <FolderPlus className="h-3 w-3" /> Add folder
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </StaggerItem>
              );
            })}
          </Stagger>
        )}
        {hiddenResults > 0 && (
          <p role="status" className="px-3 py-2 text-sp-11 text-sp-dim">
            {hiddenResults.toLocaleString('en-US')} more. Type more to narrow the search.
          </p>
        )}
      </div>
    </TabsContent>
  );
}

interface CollectionMenuProps {
  collection: Collection;
  isElectron: boolean;
  isFileCollection: boolean;
  isMockRunning: boolean;
  onAddFolder: (collectionId: string) => void;
  onAddRequest: (collectionId: string) => void;
  onDelete: (collectionId: string) => void;
  onDuplicate: (collectionId: string) => void;
  onExport: (collectionId: string, format: ExportFormat) => void;
  onGit: (collection: Collection) => void;
  onOpenDocs: (collection: Collection) => void;
  onOpenInExplorer: (collectionId: string) => void;
  onOpenSettings: (collection: Collection) => void;
  onRun: (collectionId: string) => void;
  onSaveToFiles: (collectionId: string) => void;
  onStartRename: (collectionId: string, name: string) => void;
  onSync: (collectionId: string) => void;
  onToggleMock: (collectionId: string) => void;
}

function CollectionMenu({
  collection,
  isElectron,
  isFileCollection,
  isMockRunning,
  onAddFolder,
  onAddRequest,
  onDelete,
  onDuplicate,
  onExport,
  onGit,
  onOpenDocs,
  onOpenInExplorer,
  onOpenSettings,
  onRun,
  onSaveToFiles,
  onStartRename,
  onSync,
  onToggleMock,
}: CollectionMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 shrink-0"
          aria-label="Collection options"
        >
          <MoreVertical className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onRun(collection.id)} className="text-xs">
          <Play className="mr-2 h-3.5 w-3.5" />
          Run collection
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onAddRequest(collection.id)} className="text-xs">
          <FilePlus className="mr-2 h-3.5 w-3.5" />
          New request
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAddFolder(collection.id)} className="text-xs">
          <FolderPlus className="mr-2 h-3.5 w-3.5" />
          New folder
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => onStartRename(collection.id, collection.name)}
          className="text-xs"
        >
          <Pencil className="mr-2 h-3.5 w-3.5" />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onDuplicate(collection.id)} className="text-xs">
          <Copy className="mr-2 h-3.5 w-3.5" />
          Duplicate
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onOpenDocs(collection)} className="text-xs">
          <FileText className="mr-2 h-3.5 w-3.5" />
          View API docs
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="text-xs">
            <Download className="mr-2 h-3.5 w-3.5" />
            Export
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {EXPORT_MENU_ITEMS.map(({ format, label }) => (
              <DropdownMenuItem
                key={format}
                onClick={() => onExport(collection.id, format)}
                className="text-xs"
              >
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <ShareCollectionMenuItem collectionId={collection.id} />
        <BucketSyncMenuItem collectionId={collection.id} isFileCollection={isFileCollection} />
        {isElectron && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onToggleMock(collection.id)} className="text-xs">
              {isMockRunning ? (
                <>
                  <Square className="mr-2 h-3.5 w-3.5" />
                  Stop mock server
                </>
              ) : (
                <>
                  <Play className="mr-2 h-3.5 w-3.5" />
                  Start mock server
                </>
              )}
            </DropdownMenuItem>
            {isFileCollection ? (
              <>
                <DropdownMenuItem onClick={() => onGit(collection)} className="text-xs">
                  <GitBranch className="mr-2 h-3.5 w-3.5" />
                  Git…
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => onOpenInExplorer(collection.id)}
                  className="text-xs"
                >
                  <FolderOpen className="mr-2 h-3.5 w-3.5" />
                  {revealInFileManagerLabel()}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onSync(collection.id)} className="text-xs">
                  <HardDrive className="mr-2 h-3.5 w-3.5" />
                  Sync to disk
                </DropdownMenuItem>
              </>
            ) : (
              <DropdownMenuItem onClick={() => onSaveToFiles(collection.id)} className="text-xs">
                <HardDrive className="mr-2 h-3.5 w-3.5" />
                Save as files
              </DropdownMenuItem>
            )}
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onOpenSettings(collection)} className="text-xs">
          <Settings2 className="mr-2 h-3.5 w-3.5" />
          Collection settings
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => onDelete(collection.id)}
          className="text-destructive focus:text-destructive text-xs"
        >
          <Trash2 className="mr-2 h-3.5 w-3.5" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The OS file manager's own wording for "reveal this folder". */
function revealInFileManagerLabel(): string {
  const platform = getPlatform();
  if (platform === 'darwin') return 'Show in Finder';
  if (platform === 'win32') return 'Show in Explorer';
  return 'Open containing folder';
}
