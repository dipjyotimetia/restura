import { Ellipsis, Plus, Send } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TextField, VariableText } from '@/components/ui/spatial';
import { isKeyPress } from '@/lib/shared/ime';
import {
  type MessageTemplateBase,
  moveTemplate,
  removeTemplate,
  renameTemplate,
} from '@/lib/shared/streaming/messageTemplates';

export interface MessageTemplateListProps<T extends MessageTemplateBase> {
  templates: readonly T[];
  /** Persist the edited list (create / rename / delete / reorder). */
  onChange: (next: T[]) => void;
  /** Copy a template into the composer. */
  onLoad: (template: T) => void;
  /** Send a template as-is (variables are resolved by the caller at send time). */
  onSend: (template: T) => void;
  /** Build a template from the composer's current contents (null = nothing to save). */
  createFromComposer: () => T | null;
  canSend: boolean;
  /** What the template holds, beside its name: its body, or its topic. */
  describe: (template: T) => string;
  noun?: 'message' | 'event';
}

const iconButton =
  'inline-flex size-7 shrink-0 items-center justify-center rounded-sp-btn text-sp-muted hover:bg-sp-hover hover:text-sp-text disabled:pointer-events-none disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent';

/**
 * Saved messages of a streaming client's compose box (#974). Click one (or
 * Enter) to load it; the send button or Shift+Enter sends it straight away.
 */
export function MessageTemplateList<T extends MessageTemplateBase>({
  templates,
  onChange,
  onLoad,
  onSend,
  createFromComposer,
  canSend,
  describe,
  noun = 'message',
}: MessageTemplateListProps<T>) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  // Set by the menu's Rename; the field opens once the menu has let go of focus.
  const renameNext = useRef<T | null>(null);

  const startRename = (template: T) => {
    setEditingId(template.id);
    setDraftName(template.name);
  };
  const commitRename = () => {
    if (editingId) onChange(renameTemplate(templates, editingId, draftName));
    setEditingId(null);
  };
  const saveCurrent = () => {
    const created = createFromComposer();
    if (!created) return;
    onChange([...templates, created]);
    startRename(created);
  };

  return (
    <div
      className="shrink-0 border-b border-sp-line px-2 py-1.5"
      data-testid="message-template-list"
    >
      {templates.length > 0 && (
        <ul className="max-h-36 overflow-auto" aria-label={`Saved ${noun}s`}>
          {templates.map((template, index) => (
            <li
              key={template.id}
              className="flex items-center gap-1 rounded-sp-btn pl-1 hover:bg-sp-hover"
            >
              {editingId === template.id ? (
                <TextField
                  size="sm"
                  autoFocus
                  value={draftName}
                  aria-label={`Rename saved ${noun}`}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (isKeyPress(e, 'Enter')) {
                      e.preventDefault();
                      commitRename();
                    } else if (isKeyPress(e, 'Escape')) {
                      e.preventDefault();
                      setEditingId(null);
                    }
                  }}
                  className="flex-1"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => onLoad(template)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.shiftKey) {
                      e.preventDefault();
                      if (canSend) onSend(template);
                    }
                  }}
                  title="Load into composer (Shift+Enter to send)"
                  className="flex h-7 min-w-0 flex-1 items-center gap-3 rounded-sp-btn text-left text-sp-12 focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
                >
                  <span className="max-w-[50%] shrink-0 truncate text-sp-text">
                    {template.name}
                  </span>
                  <span className="min-w-0 truncate font-mono text-sp-dim">
                    <VariableText text={describe(template)} />
                  </span>
                </button>
              )}
              <button
                type="button"
                className={iconButton}
                onClick={() => onSend(template)}
                disabled={!canSend}
                aria-label={`Send ${template.name}`}
                title="Send"
              >
                <Send className="size-3.5" aria-hidden="true" />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className={iconButton}
                    aria-label={`More actions for ${template.name}`}
                    title="More actions"
                  >
                    <Ellipsis className="size-3.5" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  onCloseAutoFocus={(event) => {
                    if (!renameNext.current) return;
                    event.preventDefault();
                    startRename(renameNext.current);
                    renameNext.current = null;
                  }}
                >
                  <DropdownMenuItem
                    onSelect={() => {
                      renameNext.current = template;
                    }}
                  >
                    Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={index === 0}
                    onSelect={() => onChange(moveTemplate(templates, template.id, -1))}
                  >
                    Move up
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={index === templates.length - 1}
                    onSelect={() => onChange(moveTemplate(templates, template.id, 1))}
                  >
                    Move down
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onSelect={() => onChange(removeTemplate(templates, template.id))}
                  >
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={saveCurrent}
        className="inline-flex h-7 items-center gap-1 rounded-sp-btn px-1 text-sp-12 text-sp-muted hover:bg-sp-hover hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
      >
        <Plus className="size-3.5" aria-hidden="true" /> Save this {noun}
      </button>
    </div>
  );
}

export default MessageTemplateList;
