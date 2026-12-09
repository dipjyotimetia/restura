'use client';

import { AlertTriangle, Clock, FileText } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { GitMergeResolver } from '@/components/shared/GitMergeResolver';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { ConflictState } from '@/store/useFileCollectionStore';
import {
  loadCollectionFromDirectory,
  resolveFolderSyncConflict,
  syncFileCollection,
  useFileCollectionStore,
} from '@/store/useFileCollectionStore';

interface ConflictDialogProps {
  conflict: ConflictState | null;
  onClose: () => void;
}

export function ConflictDialog({ conflict, onClose }: ConflictDialogProps) {
  const [isLoading, setIsLoading] = useState(false);
  const removeConflict = useFileCollectionStore((state) => state.removeConflict);
  const getFileInfo = useFileCollectionStore((state) => state.getFileInfo);

  if (!conflict) return null;

  if (conflict.syncConflicts?.length) {
    const details = conflict.syncConflicts;
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-[960px]">
          <DialogHeader icon={AlertTriangle} tone="warning">
            <DialogTitle>Synced folder conflict</DialogTitle>
            <DialogDescription>{conflict.message}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            {details.map((detail) => (
              <div
                key={detail.id}
                className="flex items-center justify-between gap-2 text-sp-11-5 text-sp-muted"
              >
                <span className="truncate font-mono">
                  {detail.relatedPaths[0] ?? detail.path} → {detail.path}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isLoading}
                  aria-label={`Keep both ${detail.relatedPaths[0] ?? detail.path}`}
                  onClick={async () => {
                    setIsLoading(true);
                    try {
                      const error = await resolveFolderSyncConflict(conflict.collectionId, {
                        conflictId: detail.id,
                        kind: 'keep-both',
                      });
                      if (error) toast.error(error);
                      else if (details.length <= 1) onClose();
                    } finally {
                      setIsLoading(false);
                    }
                  }}
                >
                  Keep both (not a conflict)
                </Button>
              </div>
            ))}
          </div>
          <GitMergeResolver
            state={{ conflicts: details }}
            title="Conflicting files"
            description="Restura keeps the cloud drive's conflict copy until you resolve it; resolving writes the merged file and removes the copy."
            busy={isLoading}
            onBusyChange={setIsLoading}
            getConflict={async (id) =>
              details.find((detail) => detail.id === id) ?? 'Conflict no longer exists'
            }
            resolveConflict={async (resolution) => {
              const error = await resolveFolderSyncConflict(conflict.collectionId, resolution);
              if (!error && details.length <= 1) onClose();
              return error;
            }}
          />
        </DialogContent>
      </Dialog>
    );
  }

  const handleKeepLocal = async () => {
    setIsLoading(true);
    try {
      // Save local version to disk. On failure keep the conflict and the
      // dialog open so the user can retry or choose the disk version instead.
      const result = await syncFileCollection(conflict.collectionId);
      if (!result.success) {
        toast.error(result.error ?? 'Failed to save the local version to disk');
        return;
      }
      removeConflict(conflict.collectionId, conflict.itemId);
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to resolve the conflict');
    } finally {
      setIsLoading(false);
    }
  };

  const handleLoadExternal = async () => {
    setIsLoading(true);
    try {
      const fileInfo = getFileInfo(conflict.collectionId);
      if (fileInfo) {
        // Reload replaces the existing collection in place, preserving tab and
        // file-registry identity.
        const result = await loadCollectionFromDirectory(fileInfo.directoryPath);
        if (!result.success) {
          toast.error(result.error ?? 'Failed to load the version on disk');
          return;
        }
      }
      removeConflict(conflict.collectionId, conflict.itemId);
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to resolve the conflict');
    } finally {
      setIsLoading(false);
    }
  };

  const formatTime = (timestamp: number) => {
    return new Date(timestamp).toLocaleString();
  };

  return (
    <Dialog open={!!conflict} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader icon={AlertTriangle} tone="warning">
          <DialogTitle>File changed on disk</DialogTitle>
          <DialogDescription>
            The file has been modified externally while you were editing. Choose how to resolve this
            conflict.
            {conflict.unsavedSecrets ? (
              <>
                {' '}
                It can't be merged automatically: this collection holds secret values that exist
                only in this window. Move them to the vault (a secret handle) so future changes
                merge. Keep local saves your version and archives the external change; Load external
                loses the unsaved secrets.
              </>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="flex items-start gap-3 p-3 rounded-md bg-muted">
            <FileText className="h-4 w-4 mt-0.5 text-muted-foreground" />
            <div className="flex-1 min-w-0">
              <div className="font-medium truncate">{conflict.itemName}</div>
              <div className="text-xs text-muted-foreground truncate">{conflict.filePath}</div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 text-sm">
            <div className="space-y-1">
              <div className="font-medium">Your version</div>
              <div className="flex items-center gap-1 text-muted-foreground">
                <Clock className="h-3 w-3" />
                {formatTime(conflict.localModified)}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-medium">External version</div>
              <div className="flex items-center gap-1 text-muted-foreground">
                <Clock className="h-3 w-3" />
                {formatTime(conflict.externalModified)}
              </div>
            </div>
          </div>

          {conflict.message && (
            <div className="text-sm text-muted-foreground">{conflict.message}</div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={handleLoadExternal} disabled={isLoading}>
            Load external
          </Button>
          <Button onClick={handleKeepLocal} disabled={isLoading}>
            {isLoading ? 'Saving...' : 'Keep local'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
