import type * as React from 'react';
import { useRef } from 'react';
import { Button } from '@/components/ui/button';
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
import { CAPABILITIES } from '@/lib/shared/capabilities';
import { isElectron } from '@/lib/shared/platform';
import { restoreUrlFocus } from '@/lib/shared/urlFocus';
import { cn } from '@/lib/shared/utils';
import type { RequestMode } from '@/types';
import {
  ARIA_DISABLED_CLASSES,
  DESKTOP_ONLY_ACTION_TITLE,
  DesktopOnlyBadge,
} from './DesktopOnlyBadge';

/**
 * The one new-request protocol list. The "+" picker, "Open as…", the empty
 * workspace, the first-run welcome and the command palette all read this, so
 * order, names and desktop-only gating can't drift apart.
 */
export interface ProtocolOption {
  mode: RequestMode;
  /** Full name: "WebSocket", "Socket.IO", "GraphQL", … */
  label: string;
  /** "New WebSocket request" style action label. */
  commandLabel: string;
  chip: string;
  desktopOnly: boolean;
  /** Why the mode is desktop-only (the capability notes, or a generic line). */
  desktopOnlyReason: string;
}

export const PROTOCOL_OPTIONS: readonly ProtocolOption[] = MODES_IN_MENU_ORDER.map((mode) => {
  const d = MODE_DESCRIPTORS[mode];
  const notes = d.capability ? CAPABILITIES[d.capability].notes : undefined;
  return {
    mode,
    label: d.label,
    commandLabel: d.commandLabel,
    chip: d.chip,
    desktopOnly: d.desktopOnly === true,
    desktopOnlyReason: notes
      ? `Desktop only — needs the Restura desktop app (${notes.replace(/\.$/, '')}).`
      : DESKTOP_ONLY_ACTION_TITLE,
  };
});

/** Reason the option can't run here, or undefined when it can. */
export function protocolGateReason(option: ProtocolOption): string | undefined {
  return option.desktopOnly && !isElectron() ? option.desktopOnlyReason : undefined;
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
            {reason ? <DesktopOnlyBadge title={reason} className="ml-auto" /> : hint?.(o.mode)}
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
  exclude?: readonly RequestMode[];
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  onOpenChange?: (open: boolean) => void;
}

/** Dropdown of every protocol, opened from `trigger`. */
export function ProtocolPicker({
  trigger,
  onSelect,
  exclude,
  align = 'start',
  sideOffset = 6,
  onOpenChange,
}: ProtocolPickerProps) {
  // Picking opens a tab that takes focus; only a dismissed menu gives it back.
  const picked = useRef(false);
  return (
    <DropdownMenu {...(onOpenChange ? { onOpenChange } : {})}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        sideOffset={sideOffset}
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
          {...(exclude ? { exclude } : {})}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ProtocolButtonListProps {
  onSelect: (mode: RequestMode) => void;
  /** Smaller buttons for tight cards (first-run welcome). */
  compact?: boolean;
  className?: string;
}

/** The same protocol list as a row of buttons (empty workspace, welcome). */
export function ProtocolButtonList({ onSelect, compact, className }: ProtocolButtonListProps) {
  return (
    <TooltipProvider delayDuration={200}>
      <ul
        className={cn('flex flex-wrap gap-2', compact && 'gap-1.5', className)}
        aria-label="New request"
      >
        {PROTOCOL_OPTIONS.map((o) => {
          const reason = protocolGateReason(o);
          const button = (
            <Button
              variant="outline"
              size="sm"
              className={cn('gap-2', compact && 'h-7 gap-1.5 px-2', ARIA_DISABLED_CLASSES)}
              aria-label={o.commandLabel}
              {...(reason ? { 'aria-disabled': true, 'aria-description': reason } : {})}
              onClick={() => {
                if (!reason) onSelect(o.mode);
              }}
            >
              <ProtoGlyph protocol={o.chip} />
              {o.label}
              {reason && <DesktopOnlyBadge title={reason} className="ml-0 @max-[160px]:hidden" />}
            </Button>
          );
          return (
            <li key={o.mode} className="@container">
              {reason ? (
                <Tooltip>
                  <TooltipTrigger asChild>{button}</TooltipTrigger>
                  <TooltipContent className="max-w-[260px]">{reason}</TooltipContent>
                </Tooltip>
              ) : (
                button
              )}
            </li>
          );
        })}
      </ul>
    </TooltipProvider>
  );
}
