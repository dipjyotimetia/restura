import { type ComponentProps, type ReactElement, type ReactNode, useState } from 'react';
import { Kbd } from '@/components/ui/spatial';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { shortcutKeys } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';

interface ShortcutTooltipProps {
  /** What the control does ("Hide sidebar"). */
  label: ReactNode;
  /** Registry id from `lib/shared/shortcuts`; its key caps render as `Kbd`. */
  shortcutId?: string | undefined;
  side?: 'top' | 'bottom' | 'left' | 'right';
  /**
   * Keeps the tooltip closed, e.g. while the control's own menu is open: Radix
   * menu triggers prevent the press that would otherwise dismiss it.
   */
  suppressed?: boolean;
  children: ReactElement;
}

/**
 * Tooltip for a chrome control: the action plus its shortcut as key caps, so
 * shortcuts are discoverable on hover/focus instead of buried in a `title`.
 */
export function ShortcutTooltip({
  label,
  shortcutId,
  side = 'bottom',
  suppressed = false,
  children,
}: ShortcutTooltipProps) {
  const [open, setOpen] = useState(false);
  if (suppressed && open) setOpen(false);
  const keys = shortcutId ? shortcutKeys(shortcutId) : undefined;
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip open={open && !suppressed} onOpenChange={setOpen}>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side} className="flex items-center gap-2">
          <span>{label}</span>
          {keys && (
            <span className="flex items-center gap-0.5" data-testid="shortcut-keys">
              {keys.map((k) => (
                <Kbd key={k} size="xs">
                  {k}
                </Kbd>
              ))}
            </span>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

interface ChromeIconButtonProps extends Omit<ComponentProps<'button'>, 'aria-label'> {
  /** The tooltip, and the button's name unless `name` says more. */
  label: string;
  /** Accessible name when the button also shows a state ("Console, 2 failed requests"). */
  name?: string;
  /** Registry shortcut shown in the tooltip. */
  shortcutId?: string;
}

/** A quiet top-bar button: an icon, with a short state beside it only when there is one. */
export function ChromeIconButton({
  label,
  name = label,
  shortcutId,
  className,
  children,
  ...props
}: ChromeIconButtonProps) {
  return (
    <ShortcutTooltip label={label} shortcutId={shortcutId}>
      <button
        type="button"
        aria-label={name}
        className={cn(
          'inline-flex h-[30px] min-w-[30px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-sp-btn pointer-coarse:h-9 pointer-coarse:min-w-9',
          'text-sp-12 text-sp-muted transition-colors hover:bg-sp-hover hover:text-sp-text [&_svg]:size-4 [&_svg]:shrink-0',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
          className
        )}
        {...props}
      >
        {children}
      </button>
    </ShortcutTooltip>
  );
}
