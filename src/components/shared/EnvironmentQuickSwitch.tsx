import { cloneElement, type KeyboardEvent, type ReactElement, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { envColorFor } from '@/features/environments/lib/envColor';
import { isKeyPress } from '@/lib/shared/ime';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';

/** From this many environments on, the list has a filter box. */
const FILTER_FROM = 10;

interface EnvironmentQuickSwitchProps {
  /** The control that opens the switcher (the top-bar pill, the status-bar item). */
  trigger: ReactElement<{ onClick?: () => void }>;
  onOpenManager: () => void;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom';
}

/**
 * Environment quick switch shared by the top-bar pill and the status bar, so
 * both behave the same: a menu of environments with the full manager one item
 * away. With no environments yet, the trigger opens the manager directly so
 * the create flow stays one click.
 */
export function EnvironmentQuickSwitch({
  trigger,
  onOpenManager,
  align = 'center',
  side = 'bottom',
}: EnvironmentQuickSwitchProps) {
  const { environments, activeEnvironmentId, setActiveEnvironment } = useEnvironmentStore(
    useShallow((s) => ({
      environments: s.environments,
      activeEnvironmentId: s.activeEnvironmentId,
      setActiveEnvironment: s.setActiveEnvironment,
    }))
  );
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  if (environments.length === 0) return cloneElement(trigger, { onClick: onOpenManager });

  const needle = query.trim().toLowerCase();
  const shown = environments.filter((env) => env.name.toLowerCase().includes(needle));
  const changeOpen = (next: boolean) => {
    setOpen(next);
    setQuery('');
  };

  // Typing anywhere in the menu goes to the filter; Radix would treat it as a
  // jump to an item.
  const typeIntoFilter = (event: KeyboardEvent) => {
    const filter = filterRef.current;
    if (!filter || event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target !== filter && event.key === ' ') return;
    filter.focus();
    event.stopPropagation();
  };
  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const first = shown[0];
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      listRef.current?.querySelector<HTMLElement>('[role="menuitemradio"]')?.focus();
    } else if (isKeyPress(event, 'Enter') && needle && first) {
      event.preventDefault();
      setActiveEnvironment(first.id);
      changeOpen(false);
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        side={side}
        sideOffset={6}
        className="flex min-w-[200px] flex-col overflow-hidden"
        onKeyDownCapture={typeIntoFilter}
      >
        {environments.length >= FILTER_FROM && (
          <input
            ref={filterRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onFilterKeyDown}
            aria-label="Filter environments"
            placeholder="Filter environments"
            className="mb-1 h-7 shrink-0 rounded-sp-btn border border-sp-line bg-sp-field px-2 text-sp-12 text-sp-text placeholder:text-sp-dim focus:outline-none focus:ring-2 focus:ring-inset focus:ring-sp-accent"
          />
        )}
        <DropdownMenuRadioGroup
          ref={listRef}
          className="min-h-0 overflow-y-auto"
          value={activeEnvironmentId ?? ''}
          onValueChange={(id) => setActiveEnvironment(id || null)}
        >
          {!needle && <DropdownMenuRadioItem value="">No environment</DropdownMenuRadioItem>}
          {shown.map((env) => (
            <DropdownMenuRadioItem key={env.id} value={env.id}>
              <span
                className="mr-2 inline-block size-1.5 shrink-0 rounded-full"
                style={{ background: envColorFor(env) }}
                aria-hidden="true"
              />
              {env.name}
            </DropdownMenuRadioItem>
          ))}
          {shown.length === 0 && (
            <p className="px-2 py-1.5 text-sp-12 text-sp-muted">No matching environment</p>
          )}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator className="shrink-0" />
        <DropdownMenuItem className="shrink-0" onSelect={onOpenManager}>
          Manage environments…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
