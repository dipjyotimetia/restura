'use client';

import { SyncChannelInUseError } from '@shared/sync/types';
import { FolderOpen, FolderPlus, GitBranch } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { selectCollectionDirectory } from '@/store/lib/fileCollectionShell';
import { openFolder } from '@/store/lib/relinkFolder';
import { useCollectionStore } from '@/store/useCollectionStore';
import {
  exportCollectionToFiles,
  isElectronEnvironment,
  loadCollectionFromDirectory,
} from '@/store/useFileCollectionStore';

/** Shown when "Save as files" meets a bucket-bound collection (ADR 0047 invariant 5). */
export const BUCKET_BOUND_EXPORT_MESSAGE =
  'This collection syncs to a bucket. Disconnect it from the bucket first.';

/** Export, translating a refusal (bucket-bound, unreadable binding state) into a result. */
async function exportToFiles(
  collectionId: string,
  directoryPath: string
): Promise<{ success: boolean; error?: string }> {
  try {
    return await exportCollectionToFiles(collectionId, directoryPath);
  } catch (error) {
    const message =
      error instanceof SyncChannelInUseError && error.existing === 's3'
        ? BUCKET_BOUND_EXPORT_MESSAGE
        : `Could not save the collection: ${error instanceof Error ? error.message : String(error)}`;
    toast.error(message);
    return { success: false, error: message };
  }
}

interface CollectionDirectoryPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'open' | 'save' | 'clone';
  collectionId?: string; // For save mode - which collection to export
  onSuccess?: (collectionId: string) => void;
}

/** Only the root document keeps a folder closed when it can't be read: say what to do about it. */
function openErrorText(error: string | undefined): string {
  if (!error) return 'Failed to load collection';
  return /is not valid YAML|^Could not read /.test(error)
    ? `${error}. Fix that file in a text editor, or move it out of the folder, then choose Open again.`
    : error;
}

export function CollectionDirectoryPicker({
  open,
  onOpenChange,
  mode,
  collectionId,
  onSuccess,
}: CollectionDirectoryPickerProps) {
  const [directoryPath, setDirectoryPath] = useState('');
  const [collectionName, setCollectionName] = useState('');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createNewCollection = useCollectionStore((state) => state.createNewCollection);
  const addCollection = useCollectionStore((state) => state.addCollection);
  const getCollectionById = useCollectionStore((state) => state.getCollectionById);

  const handleSelectDirectory = async () => {
    const selected = await selectCollectionDirectory();
    if (selected) {
      setDirectoryPath(selected);
      setError(null);

      // Auto-fill collection name from directory
      if (mode === 'open') {
        const name = selected.split('/').pop() || selected.split('\\').pop() || 'Collection';
        setCollectionName(name.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));
      }
    }
  };

  const handleConfirm = async () => {
    if (!directoryPath) {
      setError('Select a folder');
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      if (mode === 'open') {
        // Guarded: a folder already open is never raw-reloaded over memory.
        const result = await openFolder(directoryPath);
        if (result.success && result.collection) {
          onSuccess?.(result.collection.id);
          onOpenChange(false);
          resetState();
        } else {
          setError(openErrorText(result.error));
        }
      } else if (mode === 'clone') {
        const electron = window.electron;
        if (!electron?.git) {
          setError('Git is only available in the desktop app');
          return;
        }
        const clone = await electron.git.clone(directoryPath, remoteUrl, collectionName.trim());
        if (!clone.ok) {
          setError(clone.error);
          return;
        }
        // Registration is deliberately after the main-side OpenCollection
        // validation and happens only when the standard loader succeeds.
        const result = await loadCollectionFromDirectory(clone.workspace.directoryPath);
        if (result.success && result.collection) {
          onSuccess?.(result.collection.id);
          onOpenChange(false);
          resetState();
        } else {
          setError(result.error || 'Cloned workspace could not be opened');
        }
      } else if (mode === 'save' && collectionId) {
        const result = await exportToFiles(collectionId, directoryPath);
        if (result.success) {
          onSuccess?.(collectionId);
          onOpenChange(false);
          resetState();
        } else {
          setError(result.error || 'Failed to export collection');
        }
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateNew = async () => {
    if (!directoryPath) {
      setError('Select a folder');
      return;
    }

    if (!collectionName.trim()) {
      setError('Enter a collection name');
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const collection = createNewCollection(collectionName.trim());
      addCollection(collection);

      const result = await exportToFiles(collection.id, directoryPath);
      if (result.success) {
        onSuccess?.(collection.id);
        onOpenChange(false);
        resetState();
      } else {
        setError(result.error || 'Failed to create collection');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const resetState = () => {
    setDirectoryPath('');
    setCollectionName('');
    setRemoteUrl('');
    setError(null);
  };

  if (!isElectronEnvironment()) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>File collections</DialogTitle>
            <DialogDescription>
              File-based collections are only available in the desktop app.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) resetState();
        onOpenChange(value);
      }}
    >
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {mode === 'open' ? (
              <>
                <FolderOpen className="h-5 w-5" />
                Open collection from folder
              </>
            ) : mode === 'clone' ? (
              <>
                <GitBranch className="h-5 w-5" /> Clone OpenCollection workspace
              </>
            ) : (
              <>
                <FolderPlus className="h-5 w-5" />
                Save collection to folder
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            {mode === 'open'
              ? 'Select a folder containing a collection to open. The folder must contain an opencollection.yml file.'
              : mode === 'clone'
                ? 'Clone into a new folder. Restura opens it only after validating its OpenCollection workspace.'
                : 'Select a folder to save this collection as YAML files for Git version control.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="collection-folder-path">Folder</Label>
            <div className="flex gap-2">
              <Input
                id="collection-folder-path"
                value={directoryPath}
                onChange={(e) => setDirectoryPath(e.target.value)}
                placeholder="/path/to/collection"
                className="flex-1"
              />
              <Button variant="outline" onClick={handleSelectDirectory}>
                Browse
              </Button>
            </div>
          </div>

          {mode === 'clone' && (
            <div className="space-y-2">
              <Label htmlFor="collection-remote-url">Remote URL</Label>
              <Input
                id="collection-remote-url"
                value={remoteUrl}
                onChange={(e) => setRemoteUrl(e.target.value)}
                placeholder="https://github.com/org/workspace.git"
              />
              <Label htmlFor="collection-new-folder-name">New folder name</Label>
              <Input
                id="collection-new-folder-name"
                value={collectionName}
                onChange={(e) => setCollectionName(e.target.value)}
                placeholder="workspace"
              />
            </div>
          )}

          {mode === 'open' && (
            <div className="space-y-2">
              <Label htmlFor="collection-open-name">Collection name (optional)</Label>
              <Input
                id="collection-open-name"
                value={collectionName}
                onChange={(e) => setCollectionName(e.target.value)}
                placeholder="Will use folder name if empty"
              />
            </div>
          )}

          {mode === 'save' && collectionId && (
            <div className="p-3 rounded-sp-btn bg-sp-surface-lo text-sm">
              Saving: <span className="font-medium">{getCollectionById(collectionId)?.name}</span>
            </div>
          )}

          {error && (
            <div role="alert" className="text-sm text-danger">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {mode === 'open' && !directoryPath && (
            <Button onClick={handleCreateNew} disabled={isLoading || !collectionName.trim()}>
              <FolderPlus className="h-4 w-4" />
              Create new
            </Button>
          )}
          <Button
            onClick={handleConfirm}
            disabled={
              isLoading ||
              !directoryPath ||
              (mode === 'clone' && (!remoteUrl.trim() || !collectionName.trim()))
            }
          >
            {isLoading
              ? 'Loading…'
              : mode === 'open'
                ? 'Open'
                : mode === 'clone'
                  ? 'Clone and open'
                  : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
