import { carryGuardMarkers } from '@shared/collections/tree-edit';
import { FolderPlus } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useState } from 'react';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { itemIdOfRequest, savedItem } from '@/features/auth/lib/savedItemRequestId';
import {
  snapshotBrokerTab,
  USERINFO_STRIPPED_WARNING,
} from '@/features/collections/lib/brokerPresets';
import { saveToCollectionBlockedReason } from '@/features/collections/lib/collectable';
import { flatFolders } from '@/features/collections/lib/flatFolders';
import { isNameTaken, siblingNamesForParent } from '@/features/collections/lib/names';
import { snapshotStreamTab } from '@/features/collections/lib/streamPresets';
import { focusAndSelect } from '@/hooks/useAfterMenuClose';
import { isKeyPress } from '@/lib/shared/ime';
import { cn } from '@/lib/shared/utils';
import { tabScopeItemId } from '@/store/lib/tabs';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import { type CollectionItem, isBrokerMode, isStreamPresetMode } from '@/types';
import { tabDisplayName } from './lib/tabStrip';

interface SaveToCollectionDialogProps {
  tabId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** With one collection there is nothing to choose, so it starts selected. */
const onlyId = (collections: { id: string }[]) =>
  collections.length === 1 ? (collections[0]?.id ?? '') : '';

const startMode = (collections: unknown[]): 'existing' | 'new' =>
  collections.length > 0 ? 'existing' : 'new';

export function SaveToCollectionDialog({ tabId, open, onOpenChange }: SaveToCollectionDialogProps) {
  const tab = useRequestStore((s) => s.tabs.find((t) => t.id === tabId));
  const linkTabToSavedRequest = useRequestStore((s) => s.linkTabToSavedRequest);
  const renameTab = useRequestStore((s) => s.renameTab);
  const updateRequestForTab = useRequestStore((s) => s.updateRequestForTab);
  const fieldId = useId();
  const requestNameId = `${fieldId}-request-name`;
  const collectionFieldId = `${fieldId}-collection`;
  const folderId = `${fieldId}-folder`;
  const { collections, addItemToCollection, createNewCollection, addCollection } =
    useCollectionStore(
      useShallow((s) => ({
        collections: s.collections,
        addItemToCollection: s.addItemToCollection,
        createNewCollection: s.createNewCollection,
        addCollection: s.addCollection,
      }))
    );

  // The name the tab shows: a default-named tab reads as its host + path.
  const suggestedName = tab ? tabDisplayName(tab) : 'New Request';
  const [selectedCollectionId, setSelectedCollectionId] = useState(() => onlyId(collections));
  const [selectedFolderId, setSelectedFolderId] = useState('');
  const [newCollectionName, setNewCollectionName] = useState('');
  const [requestName, setRequestName] = useState(suggestedName);
  const [mode, setMode] = useState(() => startMode(collections));

  const resetForm = useEffectEvent(() => {
    setRequestName(suggestedName);
    setMode(startMode(collections));
    setSelectedCollectionId(onlyId(collections));
    setSelectedFolderId('');
    setNewCollectionName('');
  });
  // Reset form state each time the dialog opens
  useEffect(() => {
    if (open) resetForm();
  }, [open]);

  if (!tab) return null;

  // Derive effective mode: if all collections were deleted while dialog is open,
  // fall back to 'new' so the user isn't stuck with no way to save.
  const effectiveMode = mode === 'existing' && collections.length === 0 ? 'new' : mode;

  const selectedCollection = collections.find((c) => c.id === selectedCollectionId);
  const folders = selectedCollection ? flatFolders(selectedCollection.items) : [];

  // Duplicate-name guards: collection names are unique globally, request
  // names among their target siblings (chosen folder or collection root).
  // Validate the name that will actually be saved — an empty field falls
  // back to the tab's request name.
  const effectiveRequestName = requestName.trim() || suggestedName;
  const collectionNameTaken =
    effectiveMode === 'new' &&
    isNameTaken(
      newCollectionName,
      collections.map((c) => c.name)
    );
  const validFolderId =
    selectedFolderId && folders.some((f) => f.id === selectedFolderId)
      ? selectedFolderId
      : undefined;
  const requestNameTaken =
    effectiveMode === 'existing' &&
    !!selectedCollection &&
    isNameTaken(effectiveRequestName, siblingNamesForParent(selectedCollection, validFolderId));

  // Defence in depth: entry points already disable Save for these tabs.
  const blockedReason = saveToCollectionBlockedReason(tab);

  const handleSave = () => {
    if (blockedReason) return;
    // Kafka / MQTT tabs save a secret-free connection preset (#984) built from
    // the live panel connection, not the tab's HTTP placeholder request.
    const broker = tab.modeOverride ? snapshotBrokerTab(tab, effectiveRequestName) : null;
    if (isBrokerMode(tab.modeOverride) && !broker) {
      toast.error('Open the connection panel once before saving it to a collection');
      return;
    }
    // WebSocket / Socket.IO tabs save their live connection settings,
    // composer draft and saved messages (#1209).
    const stream = tab.modeOverride ? snapshotStreamTab(tab, effectiveRequestName) : null;
    if (isStreamPresetMode(tab.modeOverride) && !stream) {
      toast.error('Open the connection panel once before saving it to a collection');
      return;
    }
    let collectionId: string;

    if (effectiveMode === 'new') {
      if (!newCollectionName.trim()) return;
      const col = createNewCollection(newCollectionName.trim());
      addCollection(col);
      collectionId = col.id;
    } else {
      if (!selectedCollectionId) return;
      collectionId = selectedCollectionId;
    }

    const itemId = uuidv4();
    // Inherited auth is found by request id, so two saved requests never share
    // one: a copy would send the credential of the collection it came from.
    const requestId = itemIdOfRequest(tab.request.id) ? uuidv4() : tab.request.id;
    // validFolderId re-checks the folder still exists — it may have been
    // deleted while the dialog was open, or selectedFolderId may be stale
    // from a prior 'existing' mode selection before the user switched to 'new'.
    const safeFolderId = effectiveMode === 'existing' ? validFolderId : undefined;
    const item: CollectionItem = {
      id: itemId,
      name: effectiveRequestName,
      type: 'request',
      request: broker
        ? broker.request
        : (stream ?? { ...tab.request, id: requestId, name: effectiveRequestName }),
    };
    // A copy of a request imported with "No Auth" or an unsupported auth stays one.
    const source = savedItem(tabScopeItemId(tab));
    addItemToCollection(
      collectionId,
      source ? carryGuardMarkers(source, item) : item,
      safeFolderId
    );
    if (broker) {
      if (broker.strippedUserinfo) toast.warning(USERINFO_STRIPPED_WARNING);
      // Credentials go to the preset's secure-storage scope, never the item.
      void broker.persistSecrets().catch(() => {
        toast.error('Saved without credentials — re-enter them after opening the preset');
      });
    }
    // The open tab now IS the saved request: carry the saved name onto it so
    // the tab strip shows that name (a default-named tab would otherwise keep
    // displaying its URL). Rename first — linking clears the dirty flag.
    renameTab(tabId, effectiveRequestName);
    if (requestId !== tab.request.id) updateRequestForTab(tabId, { id: requestId });
    linkTabToSavedRequest(tabId, itemId);
    onOpenChange(false);
  };

  const canSave =
    !blockedReason &&
    !collectionNameTaken &&
    !requestNameTaken &&
    (effectiveMode === 'new'
      ? newCollectionName.trim().length > 0
      : selectedCollectionId.length > 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader icon={FolderPlus}>
          <DialogTitle>Save to collection</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {blockedReason && (
            <p role="alert" className="text-xs text-destructive">
              {blockedReason}
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor={requestNameId} className="text-xs">
              Request name
            </Label>
            <Input
              id={requestNameId}
              value={requestName}
              onChange={(e) => setRequestName(e.target.value)}
              className="h-8 text-sm"
              placeholder="Request name"
              onKeyDown={(e) => {
                if (isKeyPress(e, 'Enter') && canSave) handleSave();
              }}
              ref={focusAndSelect}
            />
            {requestNameTaken && (
              <p className="text-xs text-destructive">
                A request or folder with this name already exists there
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={collectionFieldId} className="text-xs">
              Collection
            </Label>
            {collections.length > 0 && (
              <div className="mb-2 flex gap-0.5 rounded-sp-btn border border-sp-line bg-sp-surface-lo p-0.5">
                <Button
                  size="sm"
                  variant="ghost"
                  className={cn(
                    'flex-1 rounded-sp-chip text-xs',
                    effectiveMode === 'existing' ? 'sp-lozenge' : 'text-sp-muted'
                  )}
                  onClick={() => setMode('existing')}
                >
                  Existing
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className={cn(
                    'flex-1 rounded-sp-chip text-xs',
                    effectiveMode === 'new' ? 'sp-lozenge' : 'text-sp-muted'
                  )}
                  onClick={() => {
                    setMode('new');
                    setSelectedFolderId('');
                  }}
                >
                  New
                </Button>
              </div>
            )}

            {effectiveMode === 'existing' ? (
              <Select
                value={selectedCollectionId}
                onValueChange={(id) => {
                  setSelectedCollectionId(id);
                  setSelectedFolderId('');
                }}
              >
                <SelectTrigger id={collectionFieldId} className="h-8 text-sm">
                  <SelectValue placeholder="Choose a collection…" />
                </SelectTrigger>
                <SelectContent>
                  {collections.map((col) => (
                    <SelectItem key={col.id} value={col.id} className="text-sm">
                      {col.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={collectionFieldId}
                value={newCollectionName}
                onChange={(e) => setNewCollectionName(e.target.value)}
                className="h-8 text-sm"
                placeholder="New collection name"
                onKeyDown={(e) => {
                  if (isKeyPress(e, 'Enter') && canSave) handleSave();
                }}
              />
            )}
            {collectionNameTaken && (
              <p className="text-xs text-destructive">A collection with this name already exists</p>
            )}
          </div>

          {effectiveMode === 'existing' && folders.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor={folderId} className="text-xs">
                Folder (optional)
              </Label>
              <Select value={selectedFolderId} onValueChange={setSelectedFolderId}>
                <SelectTrigger id={folderId} className="h-8 text-sm">
                  <SelectValue placeholder="Collection root" />
                </SelectTrigger>
                <SelectContent>
                  {folders.map(({ id, name, depth }) => (
                    <SelectItem key={id} value={id} className="text-sm">
                      <span style={{ paddingLeft: depth * 12 }}>
                        {'/ '}
                        {name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={handleSave} disabled={!canSave}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
