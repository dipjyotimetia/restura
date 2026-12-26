import { ChevronDown } from 'lucide-react';
import { type KeyboardEvent, useRef, useState } from 'react';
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
import { cn } from '@/lib/shared/utils';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';

/** From this many environments on, the list has a filter box. */
const FILTER_FROM = 10;

const TRIGGER_CLASSES = cn(
  'inline-flex h-7 max-w-56 shrink-0 items-center gap-1.5 rounded-sp-btn px-2 max-sm:max-w-28 pointer-coarse:h-9',
  'text-sp-12 text-sp-muted transition-colors hover:bg-sp-hover hover:text-sp-text',
  'data-[state=open]:bg-sp-hover data-[state=open]:text-sp-text',
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent'
);

const ITEM_DOT = 'mr-2 inline-block size-1.5 shrink-0 rounded-full';

/**
 * The environment switch at the end of the tab row, next to the requests it
 * changes: a menu of environments with the full manager one item away. With no
 * environments yet it opens the manager directly, so the create flow stays one
 * click.
 */
export function EnvironmentQuickSwitch({ onOpenManager }: { onOpenManager: () => void }) {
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

  const active = environments.find((env) => env.id === activeEnvironmentId);
  const name = active?.name ?? 'No environment';
  const label = `Switch environment (current: ${name})`;
  const triggerContent = (
    <>
      {/* Only the dot is coloured: env colours are too light for text on a light canvas. */}
      {active && (
        <span
          className="block size-1.5 shrink-0 rounded-full"
          style={{ background: envColorFor(active) }}
          aria-hidden="true"
        />
      )}
      <span className={cn('truncate', active && 'text-sp-text')} title={name}>
        {name}
      </span>
      <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
    </>
  );
  if (environments.length === 0) {
    return (
      <button type="button" aria-label={label} className={TRIGGER_CLASSES} onClick={onOpenManager}>
        {triggerContent}
      </button>
    );
  }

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
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} className={TRIGGER_CLASSES}>
          {triggerContent}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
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
          {!needle && (
            <DropdownMenuRadioItem value="">
              {/* No colour of its own, but the names line up. */}
              <span className={ITEM_DOT} aria-hidden="true" />
              No environment
            </DropdownMenuRadioItem>
          )}
          {shown.map((env) => (
            <DropdownMenuRadioItem key={env.id} value={env.id}>
              <span
                className={ITEM_DOT}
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

/** Announces a switch made anywhere: this menu, the palette, the manager, a script. */
export function EnvironmentAnnouncer() {
  const name = useEnvironmentStore(
    (s) => s.environments.find((env) => env.id === s.activeEnvironmentId)?.name
  );
  return (
    <span role="status" className="sr-only">
      {`Environment: ${name ?? 'No environment'}`}
    </span>
  );
}
