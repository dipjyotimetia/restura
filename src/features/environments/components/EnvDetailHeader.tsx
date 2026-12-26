import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu';
import { Copy, Download, MoreHorizontal, PencilLine, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownItem } from '@/features/environments/components/EnvDropdownItem';
import { envColorFor } from '@/features/environments/lib/envColor';
import { useAfterMenuClose } from '@/hooks/useAfterMenuClose';
import { isKeyPress } from '@/lib/shared/ime';
import { cn } from '@/lib/shared/utils';
import type { Environment } from '@/types';

export function EnvDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-2.5 shrink-0 rounded-full"
      style={{ background: color }}
    />
  );
}

interface EnvDetailHeaderProps {
  env: Environment;
  isActive: boolean;
  /** Open in rename mode (a just-created environment). */
  startRenaming?: boolean;
  onRenameStarted?: () => void;
  onSetActive: () => void;
  onRename: (name: string) => void;
  onDuplicate: () => void;
  onExport: () => void;
  onDelete: () => void;
}

export function EnvDetailHeader({
  env,
  isActive,
  startRenaming = false,
  onRenameStarted,
  onSetActive,
  onRename,
  onDuplicate,
  onExport,
  onDelete,
}: EnvDetailHeaderProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(env.name);
  const inputRef = useRef<HTMLInputElement>(null);
  const actionsRef = useRef<HTMLButtonElement>(null);
  const menu = useAfterMenuClose();

  useEffect(() => {
    setDraft(env.name);
    setEditing(false);
  }, [env.id, env.name]);

  // Declared after the reset above so it wins on the render that opens a new environment.
  useEffect(() => {
    if (!startRenaming) return;
    setEditing(true);
    onRenameStarted?.();
  }, [startRenaming, onRenameStarted]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    const next = draft.trim();
    if (next && next !== env.name) onRename(next);
    setEditing(false);
  };

  return (
    <div className="flex items-center gap-3 px-5 py-3 border-b border-sp-line shrink-0">
      <EnvDot color={envColorFor(env)} />
      <div className="flex-1 min-w-0">
        {editing ? (
          <input
            ref={inputRef}
            aria-label="Environment name"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (isKeyPress(e, 'Enter')) commit();
              if (isKeyPress(e, 'Escape')) {
                setDraft(env.name);
                setEditing(false);
              }
            }}
            className={cn(
              'w-full h-7 px-2 rounded-sp-btn',
              'bg-sp-surface-lo border border-sp-line-strong text-sp-text text-sp-14 font-semibold',
              'focus:outline-none focus:ring-2 focus:ring-sp-accent'
            )}
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className={cn(
              'group flex items-center gap-2 text-sp-14 font-semibold text-sp-text',
              'rounded-sp-btn px-1 -mx-1 hover:bg-sp-hover transition-colors',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
            title="Click to rename"
          >
            <span className="truncate">{env.name}</span>
            <PencilLine
              size={12}
              className="text-sp-muted opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
            />
          </button>
        )}
      </div>
      {/* The list marks the active one. The button goes once pressed, so focus moves on. */}
      {!isActive && (
        <Button
          size="sm"
          onClick={() => {
            onSetActive();
            actionsRef.current?.focus();
          }}
        >
          Set as active
        </Button>
      )}
      <DropdownPrimitive.Root>
        <DropdownPrimitive.Trigger asChild>
          <Button ref={actionsRef} variant="ghost" size="icon-sm" aria-label="Environment actions">
            <MoreHorizontal />
          </Button>
        </DropdownPrimitive.Trigger>
        <DropdownPrimitive.Portal>
          <DropdownPrimitive.Content
            align="end"
            sideOffset={6}
            onCloseAutoFocus={menu.onCloseAutoFocus}
            className={cn(
              'z-[60] min-w-[180px] rounded-sp-card border border-sp-line-strong p-1 shadow-elevation-3',
              'sp-menu outline-none',
              'data-[state=open]:animate-in data-[state=closed]:animate-out',
              'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
            )}
          >
            <DropdownItem
              onSelect={() => menu.afterClose(() => setEditing(true))}
              icon={PencilLine}
            >
              Rename
            </DropdownItem>
            <DropdownItem onSelect={onDuplicate} icon={Copy}>
              Duplicate
            </DropdownItem>
            <DropdownItem onSelect={() => menu.afterClose(onExport)} icon={Download}>
              Export (Postman)
            </DropdownItem>
            <DropdownPrimitive.Separator className="my-1 h-px bg-sp-line" />
            <DropdownItem onSelect={() => menu.afterClose(onDelete)} icon={Trash2} destructive>
              Delete
            </DropdownItem>
          </DropdownPrimitive.Content>
        </DropdownPrimitive.Portal>
      </DropdownPrimitive.Root>
    </div>
  );
}
