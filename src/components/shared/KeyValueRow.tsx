import { CloudOff, Eye, EyeOff, Lock, Trash2 } from 'lucide-react';
import { memo } from 'react';
import { VariableInput } from '@/components/shared/VariableInput';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { StaggerItem } from '@/components/ui/motion';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { KeyValue } from '@/types';

/** A row may carry the collection-variable `private` flag (excluded from export). */
export type EditableKeyValue = KeyValue & { private?: boolean };

interface KeyValueRowProps {
  item: EditableKeyValue;
  revealed: boolean;
  /** Flip the shown value; `reveal: false` only hides it. */
  onToggleReveal: (id: string, reveal?: boolean) => void;
  onUpdate: (id: string, updates: Partial<EditableKeyValue>) => void;
  onDelete: (id: string) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
  itemType: string;
  enableSecrets: boolean;
  enablePrivate: boolean;
}

/** One row of the KeyValueEditor, memoized: an environment can hold hundreds. */
export const KeyValueRow = memo(function KeyValueRow({
  item,
  revealed,
  onToggleReveal,
  onUpdate,
  onDelete,
  keyPlaceholder,
  valuePlaceholder,
  itemType,
  enableSecrets,
  enablePrivate,
}: KeyValueRowProps) {
  return (
    <StaggerItem className="flex items-center gap-2 group py-1.5 px-2 rounded-sp-btn hover:bg-sp-hover transition-colors">
      <Tooltip>
        <TooltipTrigger asChild>
          <div>
            <Switch
              checked={item.enabled}
              onCheckedChange={(checked) => onUpdate(item.id, { enabled: checked })}
              className="data-[state=checked]:bg-primary"
              aria-label={item.enabled ? `Disable ${itemType}` : `Enable ${itemType}`}
            />
          </div>
        </TooltipTrigger>
        <TooltipContent>
          <p>{item.enabled ? `Disable ${itemType}` : `Enable ${itemType}`}</p>
        </TooltipContent>
      </Tooltip>
      <VariableInput
        value={item.key}
        onValueChange={(val) => onUpdate(item.id, { key: val })}
        placeholder={keyPlaceholder}
        className="flex-1 font-mono text-xs"
        aria-label={`${itemType} key`}
      />
      <div className="flex-1 flex items-center gap-1">
        <VariableInput
          value={item.value}
          onValueChange={(val) => onUpdate(item.id, { value: val })}
          placeholder={valuePlaceholder}
          type={enableSecrets && item.secret && !revealed ? 'password' : 'text'}
          className="flex-1 font-mono text-xs"
          aria-label={`${itemType} value`}
        />
        {enablePrivate && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-pressed={Boolean(item.private)}
                className={`h-6 w-6 transition-colors ${item.private ? 'text-sp-accent' : 'text-sp-dim hover:text-muted-foreground'}`}
                onClick={() => onUpdate(item.id, { private: !item.private })}
                aria-label="Keep local (exclude from export)"
              >
                <CloudOff className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>
                {item.private
                  ? 'Local only — excluded from export and Git sync'
                  : 'Keep local (exclude from export)'}
              </p>
            </TooltipContent>
          </Tooltip>
        )}
        {enableSecrets && (
          <div className="flex items-center gap-0.5">
            {item.secret && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-muted-foreground"
                    onClick={() => onToggleReveal(item.id)}
                    aria-label={revealed ? 'Hide value' : 'Reveal value'}
                  >
                    {revealed ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{revealed ? 'Hide value' : 'Reveal value'}</p>
                </TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={`h-6 w-6 transition-colors ${item.secret ? 'text-warning' : 'text-sp-dim hover:text-muted-foreground'}`}
                  onClick={() => {
                    onUpdate(item.id, { secret: !item.secret });
                    if (item.secret) onToggleReveal(item.id, false);
                  }}
                  aria-label={item.secret ? 'Unmark as secret' : 'Mark as secret'}
                >
                  <Lock className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>
                  {item.secret
                    ? 'Show value (unmark as secret)'
                    : 'Hide value (still stored in this environment)'}
                </p>
              </TooltipContent>
            </Tooltip>
          </div>
        )}
      </div>
      <AlertDialog>
        <Tooltip>
          <TooltipTrigger asChild>
            <AlertDialogTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity text-muted-foreground hover:text-destructive"
                aria-label={`Delete ${itemType}`}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </AlertDialogTrigger>
          </TooltipTrigger>
          <TooltipContent>
            <p>Delete {itemType}</p>
          </TooltipContent>
        </Tooltip>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {itemType.charAt(0).toUpperCase() + itemType.slice(1)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this {itemType}? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => onDelete(item.id)} variant="destructive">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </StaggerItem>
  );
});
