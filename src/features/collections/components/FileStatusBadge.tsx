'use client';

import { AlertCircle, FolderOpen, Loader2, RefreshCw } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/shared/utils';
import type { FileSyncUiState } from '@/store/useFileCollectionStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';

interface FileStatusBadgeProps {
  collectionId: string;
  className?: string;
  showTooltip?: boolean;
}

const stateConfig: Record<
  FileSyncUiState,
  { icon?: React.ElementType; color?: string; label: string }
> = {
  synced: {
    label: 'Saved in a folder',
  },
  modified: {
    icon: RefreshCw,
    color: 'text-warning',
    label: 'Changes not in the folder yet',
  },
  conflict: {
    icon: AlertCircle,
    color: 'text-danger',
    label: 'Files changed on disk',
  },
  loading: {
    icon: Loader2,
    color: 'text-muted-foreground animate-spin',
    label: 'Saving to the folder…',
  },
  error: {
    icon: AlertCircle,
    color: 'text-danger',
    label: 'Could not save to the folder',
  },
};

export function FileStatusBadge({
  collectionId,
  className,
  showTooltip = true,
}: FileStatusBadgeProps) {
  const fileInfo = useFileCollectionStore((state) => state.getFileInfo(collectionId));

  if (!fileInfo) {
    return null; // Not a file collection
  }

  const config = stateConfig[fileInfo.syncState];
  const Icon = config.icon;

  const badge = (
    <div className={cn('flex items-center gap-1', className)}>
      <FolderOpen className="h-3 w-3 text-muted-foreground" />
      {Icon && <Icon className={cn('h-3 w-3', config.color)} />}
    </div>
  );

  if (!showTooltip) {
    return badge;
  }

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{badge}</TooltipTrigger>
        <TooltipContent side="right">
          <div className="text-xs">
            <div className="font-medium">{config.label}</div>
            {fileInfo.error && <div className="text-danger mt-1">{fileInfo.error}</div>}
            <div className="text-muted-foreground mt-1 truncate max-w-[200px]">
              {fileInfo.directoryPath}
            </div>
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
