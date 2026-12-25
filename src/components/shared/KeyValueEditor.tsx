import { ListPlus, Plus } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { type EditableKeyValue, KeyValueRow } from '@/components/shared/KeyValueRow';
import { Button } from '@/components/ui/button';
import { Stagger } from '@/components/ui/motion';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

interface KeyValueEditorProps {
  items: EditableKeyValue[];
  onAdd: () => void;
  onUpdate: (id: string, updates: Partial<EditableKeyValue>) => void;
  onDelete: (id: string) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  addButtonText?: string;
  itemType?: string;
  enableSecrets?: boolean;
  /** Per-row "keep local" toggle for the `private` flag exporters honour. */
  enablePrivate?: boolean;
}

export default function KeyValueEditor({
  items,
  onAdd,
  onUpdate,
  onDelete,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
  addButtonText = 'Add item',
  itemType = 'item',
  enableSecrets = false,
  enablePrivate = false,
}: KeyValueEditorProps) {
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());

  // Hides the value again when `reveal` is false, else flips it.
  const toggleReveal = useCallback((id: string, reveal?: boolean) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (prev.has(id)) next.delete(id);
      else if (reveal !== false) next.add(id);
      return next;
    });
  }, []);

  // Stable, so typing in one row does not redraw the others.
  const latest = useRef({ onUpdate, onDelete });
  latest.current = { onUpdate, onDelete };
  const update = useCallback(
    (id: string, updates: Partial<EditableKeyValue>) => latest.current.onUpdate(id, updates),
    []
  );
  const remove = useCallback((id: string) => latest.current.onDelete(id), []);

  return (
    <TooltipProvider delayDuration={300}>
      <div className="space-y-3">
        {items.length === 0 && (
          <div className="flex flex-col items-center justify-center py-8 gap-2 text-sp-dim sp-inset rounded-sp-card">
            <ListPlus className="h-5 w-5" />
            <p className="text-xs font-mono">No {itemType}s added</p>
          </div>
        )}
        <Stagger show={items.length > 0}>
          {items.map((item) => (
            <KeyValueRow
              key={item.id}
              item={item}
              revealed={revealedIds.has(item.id)}
              onToggleReveal={toggleReveal}
              onUpdate={update}
              onDelete={remove}
              keyPlaceholder={keyPlaceholder}
              valuePlaceholder={valuePlaceholder}
              itemType={itemType}
              enableSecrets={enableSecrets}
              enablePrivate={enablePrivate}
            />
          ))}
        </Stagger>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button onClick={onAdd} variant="outline" size="sm">
              <Plus className="mr-2 h-4 w-4" />
              {addButtonText}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>Add new {itemType}</p>
          </TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}
