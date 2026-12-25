import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { findUnsavedAt, saveUnsavedAt } from '@/store/lib/fileCollectionSave';
import { showConflicts } from '@/store/lib/folderConflicts';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';

interface GitUnsavedNoticeProps {
  directoryPath: string | null;
  busy: boolean;
  onSaved: () => void;
}

/** Git reads the folder, so edits that live only in the app are missing from Changes. */
export function GitUnsavedNotice({ directoryPath, busy, onSaved }: GitUnsavedNoticeProps) {
  const unsaved = useFileCollectionStore((state) =>
    findUnsavedAt(state.fileCollections, directoryPath)
  );
  const [saving, setSaving] = useState(false);
  if (!unsaved) return null;

  const save = async () => {
    setSaving(true);
    const error = await saveUnsavedAt(directoryPath);
    setSaving(false);
    if (error) toast.error(`Save failed: ${error}`);
    else onSaved();
  };

  return (
    <div className="flex items-center gap-3 rounded-sp-btn border border-warning/30 bg-warning/5 p-2.5">
      <p className="text-sp-12 text-warning">
        {unsaved.syncState === 'conflict'
          ? 'The files changed on disk while this collection has unsaved edits. Resolve that conflict first.'
          : 'This collection has edits that are not saved to its folder yet, so Git does not see them.'}
      </p>
      {unsaved.syncState === 'conflict' ? (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto shrink-0"
          onClick={() => showConflicts(unsaved.collectionId)}
        >
          Resolve…
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto shrink-0"
          disabled={busy || saving}
          onClick={() => void save()}
        >
          Save to disk
        </Button>
      )}
    </div>
  );
}
