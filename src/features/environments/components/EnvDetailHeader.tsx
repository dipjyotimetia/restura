import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu';
import { Copy, Download, MoreHorizontal, PencilLine, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DropdownItem } from '@/features/environments/components/EnvDropdownItem';
import { envColorFor } from '@/features/environments/lib/envColor';
import { envHostHint as hostHint } from '@/features/environments/lib/envHint';
import { useAfterMenuClose } from '@/hooks/useAfterMenuClose';
import { isKeyPress } from '@/lib/shared/ime';
import { cn } from '@/lib/shared/utils';
import type { Environment } from '@/types';

export interface EnvStats {
  varCount: number;
  secretCount: number;
}

export interface EnvDot {
  color: string;
  size?: number;
  active?: boolean;
}

export function EnvDot({ color, size = 10, active }: EnvDot) {
  return (
    <span
      aria-hidden="true"
      className="inline-block rounded-full shrink-0"
      style={{
        width: size,
        height: size,
        background: color,
        boxShadow: active ? `0 0 0 3px ${color}33` : `0 0 0 2px ${color}22`,
      }}
    />
  );
}

interface EnvDetailHeaderProps {
  env: Environment;
  isActive: boolean;
  stats: EnvStats;
  /** Open in rename mode (a just-created environment). */
  startRenaming?: boolean;
  onRenameStarted?: () => void;
  onRename: (name: string) => void;
  onDuplicate: () => void;
  onExport: () => void;
  onDelete: () => void;
}

export function EnvDetailHeader({
  env,
  isActive,
  stats,
  startRenaming = false,
  onRenameStarted,
  onRename,
  onDuplicate,
  onExport,
  onDelete,
}: EnvDetailHeaderProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(env.name);
  const inputRef = useRef<HTMLInputElement>(null);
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

  const color = envColorFor(env);
  const host = hostHint(env);

  const commit = () => {
    const next = draft.trim();
    if (next && next !== env.name) onRename(next);
    setEditing(false);
  };

  return (
    <div className="flex items-center gap-3 px-5 py-3 border-b border-sp-line shrink-0">
      <EnvDot color={color} size={12} active={isActive} />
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
              'bg-sp-surface-lo border border-sp-line-strong text-sp-text text-sp-14 font-bold',
              'focus:outline-none focus:ring-2 focus:ring-sp-accent'
            )}
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className={cn(
              'group flex items-center gap-2 text-sp-14 font-bold text-sp-text',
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
        <div className="text-sp-11 text-sp-muted mt-0.5 font-mono">
          {stats.varCount} variable{stats.varCount === 1 ? '' : 's'}
          {stats.secretCount > 0 &&
            ` · ${stats.secretCount} secret${stats.secretCount === 1 ? '' : 's'}`}
          {host && ` · ${host}`}
        </div>
      </div>
      {isActive && (
        <span
          className="inline-flex items-center px-2 h-5 rounded-sp-pill text-sp-11 font-semibold text-sp-accent border border-sp-line"
          style={{ background: 'var(--sp-accent-tint-33)' }}
        >
          Active
        </span>
      )}
      <DropdownPrimitive.Root>
        <DropdownPrimitive.Trigger asChild>
          <button
            type="button"
            aria-label="Environment actions"
            className={cn(
              'inline-flex items-center justify-center size-8 rounded-sp-btn',
              'bg-sp-surface-lo border border-sp-line text-sp-muted',
              'hover:text-sp-text hover:bg-sp-hover transition-colors',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
          >
            <MoreHorizontal size={14} />
          </button>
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
            <DropdownItem onSelect={onExport} icon={Download}>
              Export (Postman)
            </DropdownItem>
            <DropdownPrimitive.Separator className="my-1 h-px bg-sp-line" />
            <DropdownItem onSelect={onDelete} icon={Trash2} destructive>
              Delete
            </DropdownItem>
          </DropdownPrimitive.Content>
        </DropdownPrimitive.Portal>
      </DropdownPrimitive.Root>
    </div>
  );
}
