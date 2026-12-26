import type * as React from 'react';
import { useRef } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ProtoGlyph } from '@/components/ui/spatial';
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { MODE_DESCRIPTORS, MODES_IN_MENU_ORDER } from '@/features/registry/modes';
import { isElectron } from '@/lib/shared/platform';
import { restoreUrlFocus } from '@/lib/shared/urlFocus';
import { cn } from '@/lib/shared/utils';
import type { RequestMode } from '@/types';
import {
  ARIA_DISABLED_CLASSES,
  DESKTOP_ONLY_ACTION_TITLE,
  DesktopOnlyTag,
} from './DesktopOnlyBadge';

/**
 * The one new-request protocol list. The "+" picker, "Open as…" and the
 * first-run welcome all read this, so order, names and desktop-only gating
 * can't drift apart.
 */
export interface ProtocolOption {
  mode: RequestMode;
  /** Full name: "WebSocket", "Socket.IO", "GraphQL", … */
  label: string;
  chip: string;
  desktopOnly: boolean;
}

export const PROTOCOL_OPTIONS: readonly ProtocolOption[] = MODES_IN_MENU_ORDER.map((mode) => {
  const d = MODE_DESCRIPTORS[mode];
  return {
    mode,
    label: d.label,
    chip: d.chip,
    desktopOnly: d.desktopOnly === true,
  };
});

/** Reason the option can't run here, or undefined when it can. */
export function protocolGateReason(option: ProtocolOption): string | undefined {
  return option.desktopOnly && !isElectron() ? DESKTOP_ONLY_ACTION_TITLE : undefined;
}

/** Props both Radix `DropdownMenuItem` and `ContextMenuItem` accept. */
type MenuItemComponent = React.ComponentType<{
  className?: string;
  onSelect?: (event: Event) => void;
  'aria-disabled'?: boolean;
  'aria-label'?: string;
  'aria-description'?: string;
  children?: React.ReactNode;
}>;

interface ProtocolMenuItemsProps {
  /** `DropdownMenuItem` (default) or `ContextMenuItem`. */
  item?: MenuItemComponent;
  onSelect: (mode: RequestMode) => void;
  /** Modes to leave out (e.g. the tab's current mode in "Open as…"). */
  exclude?: readonly RequestMode[];
  /** Trailing hint per mode (e.g. "URL not carried"). */
  hint?: (mode: RequestMode) => React.ReactNode;
}

/**
 * Menu rows for every protocol. Desktop-only modes stay listed on web with
 * `aria-disabled` (never Radix `disabled`, whose `pointer-events: none` would
 * swallow the tooltip), a "Desktop only" badge and a tooltip saying why.
 */
export function ProtocolMenuItems({
  item: Item = DropdownMenuItem,
  onSelect,
  exclude,
  hint,
}: ProtocolMenuItemsProps) {
  return (
    <TooltipProvider delayDuration={200}>
      {PROTOCOL_OPTIONS.filter((o) => !exclude?.includes(o.mode)).map((o) => {
        const reason = protocolGateReason(o);
        const row = (
          <Item
            key={o.mode}
            className={cn('gap-2', ARIA_DISABLED_CLASSES)}
            aria-label={o.label}
            {...(reason ? { 'aria-disabled': true, 'aria-description': reason } : {})}
            onSelect={(e) => {
              if (reason) {
                e.preventDefault();
                return;
              }
              onSelect(o.mode);
            }}
          >
            <ProtoGlyph protocol={o.chip} />
            {o.label}
            {reason ? <DesktopOnlyTag className="ml-auto" /> : hint?.(o.mode)}
          </Item>
        );
        if (!reason) return row;
        return (
          <Tooltip key={o.mode}>
            <TooltipTrigger asChild>{row}</TooltipTrigger>
            <TooltipPortal>
              <TooltipContent side="right" className="max-w-[260px]">
                {reason}
              </TooltipContent>
            </TooltipPortal>
          </Tooltip>
        );
      })}
    </TooltipProvider>
  );
}

interface ProtocolPickerProps {
  /** The element that opens the menu (rendered via `asChild`). */
  trigger: React.ReactElement;
  onSelect: (mode: RequestMode) => void;
  onOpenChange?: (open: boolean) => void;
}

/** Dropdown of every protocol, opened from `trigger`. */
export function ProtocolPicker({ trigger, onSelect, onOpenChange }: ProtocolPickerProps) {
  // Picking opens a tab that takes focus; only a dismissed menu gives it back.
  const picked = useRef(false);
  return (
    <DropdownMenu {...(onOpenChange ? { onOpenChange } : {})}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={6}
        className="min-w-[200px]"
        onCloseAutoFocus={(e) => {
          if (!picked.current) return;
          picked.current = false;
          e.preventDefault();
          restoreUrlFocus();
        }}
      >
        <ProtocolMenuItems
          onSelect={(mode) => {
            picked.current = true;
            onSelect(mode);
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
