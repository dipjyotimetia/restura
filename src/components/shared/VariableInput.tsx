import { Braces, Variable } from 'lucide-react';
import type * as React from 'react';
import { useRef, useState } from 'react';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { useVariableDetails, type VariableScope } from '@/hooks/useVariableStatus';
import { POSTMAN_VARIABLES } from '@/lib/shared/dynamicVariables';
import { isImeComposing } from '@/lib/shared/ime';
import { variableSourceLabel } from '@/lib/shared/variableScopes';

interface VariableInputProps extends React.ComponentProps<'input'> {
  value: string;
  onValueChange: (value: string) => void;
  rawInput?: boolean;
  /** Which resolver the field feeds; limits suggestions to scopes it resolves. */
  variableScope?: VariableScope;
}

/** Keys the open picker takes from the field: move the selection, or insert it. */
const PICKER_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Enter', 'Tab']);

/** What is left of a `{{token}}` after the caret; quotes end it, so JSON text stays. */
const TOKEN_REST = /^[^{}"'\r\n]*\}\}/;

export const VariableInput = ({
  value,
  onValueChange,
  rawInput,
  variableScope = 'request',
  className,
  onChange,
  onKeyDown,
  onSelect,
  onBlur,
  ref,
  ...props
}: VariableInputProps) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [insertPosition, setInsertPosition] = useState(0);
  const internalRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Every scope the request resolves against (env, globals, collection,
  // folders, script-set keys), not just the active environment. Kept once the
  // picker was open, so it does not empty while it fades out.
  const openedRef = useRef(false);
  if (open) openedRef.current = true;
  const variables = useVariableDetails(variableScope, openedRef.current);

  const checkVariableContext = (text: string, cursorPosition: number) => {
    const beforeCursor = text.slice(0, cursorPosition);
    const lastOpen = beforeCursor.lastIndexOf('{{');
    const lastClose = beforeCursor.lastIndexOf('}}');
    if (lastOpen > lastClose) {
      setOpen(true);
      setSearch(beforeCursor.slice(lastOpen + 2));
      setInsertPosition(lastOpen);
    } else {
      setOpen(false);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onValueChange(e.target.value);
    checkVariableContext(e.target.value, e.target.selectionStart || 0);
    onChange?.(e);
  };

  const handleSelect = (e: React.SyntheticEvent<HTMLInputElement, Event>) => {
    const target = e.target as HTMLInputElement;
    checkVariableContext(target.value, target.selectionStart || 0);
    onSelect?.(e);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && open) {
      setOpen(false);
      e.stopPropagation();
    }
    // Focus stays in the field, so the picker's keys are handed to its list.
    // They then belong to the picker, not to the field's own handler (e.g. the
    // URL bar's send-on-Enter). With no match there is nothing to pick.
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    if (open && plain && !isImeComposing(e)) {
      const list = listRef.current;
      const selected = list?.querySelector('[cmdk-item][aria-selected="true"]');
      if (selected && PICKER_KEYS.has(e.key)) {
        e.preventDefault();
        const key = e.key === 'Tab' ? 'Enter' : e.key;
        list?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      } else if (e.key === 'Enter') {
        setOpen(false);
      }
    }
    onKeyDown?.(e);
  };

  const insertVariable = (varName: string) => {
    const input = internalRef.current;
    const currentPos = input?.selectionStart ?? value.length;
    const before = value.slice(0, insertPosition);
    // Choosing inside an existing token replaces it whole, closing braces included.
    const after = value.slice(currentPos).replace(TOKEN_REST, '');
    const newValue = `${before}{{${varName}}}${after}`;
    onValueChange(newValue);
    setOpen(false);

    setTimeout(() => {
      if (input) {
        const newCursorPos = insertPosition + varName.length + 4;
        input.focus();
        input.setSelectionRange(newCursorPos, newCursorPos);
      }
    }, 0);
  };

  const InputComponent = rawInput ? 'input' : Input;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <InputComponent
          ref={(node: HTMLInputElement | null) => {
            internalRef.current = node;
            // A ref callback may return a cleanup (React 19): pass it on.
            if (typeof ref === 'function') return ref(node);
            if (ref) ref.current = node;
          }}
          value={value}
          onChange={handleChange}
          onSelect={handleSelect}
          onKeyDown={handleKeyDown}
          onBlur={onBlur}
          className={className}
          autoComplete="off"
          {...props}
        />
      </PopoverAnchor>
      <PopoverContent
        className="w-[380px] max-w-[calc(100vw-16px)] p-0"
        align="start"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {/* Keys handed over from the field must not reach its ancestors a second time. */}
        <Command ref={listRef} onKeyDown={(e) => e.stopPropagation()}>
          <CommandInput
            placeholder="Search variables..."
            value={search}
            onValueChange={setSearch}
            className="h-9"
          />
          <CommandList>
            <CommandEmpty>No variables found.</CommandEmpty>
            {variables.length > 0 && (
              <CommandGroup heading="Variables">
                {variables.map((v) => (
                  <CommandItem
                    key={v.name}
                    value={v.name}
                    onSelect={() => insertVariable(v.name)}
                    className="flex justify-between items-center"
                  >
                    {/* The name keeps its width: similar names differ at the end. */}
                    <div className="flex max-w-[75%] shrink-0 items-center gap-2">
                      <Variable className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span className="min-w-0 font-mono text-xs break-all">{v.name}</span>
                    </div>
                    <span className="flex items-center gap-1.5 ml-2 min-w-0 text-xs text-muted-foreground">
                      <span className="truncate max-w-[100px]">
                        {v.secret ? '••••••' : (v.value ?? '')}
                      </span>
                      <span className="shrink-0 opacity-70">{variableSourceLabel(v.source)}</span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            <CommandGroup heading="Dynamic Variables">
              {POSTMAN_VARIABLES.map((v) => (
                <CommandItem
                  key={v.name}
                  value={v.name}
                  onSelect={() => insertVariable(v.name)}
                  className="flex justify-between items-center"
                >
                  <div className="flex items-center gap-2 overflow-hidden">
                    <Braces className="h-3.5 w-3.5 text-warning shrink-0" />
                    <span className="font-mono text-xs text-warning truncate">{v.name}</span>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};
