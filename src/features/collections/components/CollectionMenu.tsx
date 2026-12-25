import {
  Copy,
  Download,
  FilePlus,
  FileText,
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
import { ShareCollectionMenuItem } from '@/features/share/components/ShareLinkEntryPoints';
import { BucketSyncMenuItem } from '@/features/sync/BucketSyncMenu';
import { getPlatform } from '@/lib/shared/platform';
import type { Collection } from '@/types';
import { EXPORT_MENU_ITEMS, type ExportFormat } from './exportMenuItems';

interface CollectionMenuProps {
  /** Also opened by a right click on the collection. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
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

export function CollectionMenu({
  open,
  onOpenChange,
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
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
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
