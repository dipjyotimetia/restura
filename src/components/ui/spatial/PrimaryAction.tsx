import { Loader2, Unplug } from 'lucide-react';
import type * as React from 'react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';
import { Kbd } from './Kbd';

/**
 * The single primary-action button every protocol editor's target bar ends
 * with. Three states, one look across HTTP, GraphQL, gRPC, SSE, WebSocket,
 * Socket.IO, Kafka, MQTT and MCP:
 *
 * - `idle`: accent CTA with the protocol's verb (Send / Run / Invoke /
 *   Connect / Stream), an icon and an optional shortcut hint.
 * - `busy`: in flight. Always clickable and always reads "Cancel" (with a
 *   spinner) when `onCancel` is supplied, so no protocol leaves the user stuck
 *   behind a disabled "Invoking…" button.
 * - `live`: an open connection/stream. Outline-danger "Disconnect" (or a
 *   custom `liveLabel`, e.g. "Stop").
 */
export type PrimaryActionState = 'idle' | 'busy' | 'live';

export interface PrimaryActionProps {
  state: PrimaryActionState;
  /** Verb shown when idle, e.g. "Send", "Invoke", "Connect". */
  label: string;
  /** Icon shown when idle. */
  icon?: React.ReactNode;
  /** Shortcut hint shown when idle, e.g. "⌘↵". */
  shortcut?: string;
  /** Fired when idle. */
  onAction: () => void;
  /** Fired when busy. Without it the busy button is disabled. */
  onCancel?: () => void;
  /** Fired when live. */
  onDisconnect?: () => void;
  /** Label when busy without `onCancel` (e.g. "Connecting…"). Default "Cancel". */
  busyLabel?: string;
  /** Label when live. Default "Disconnect". */
  liveLabel?: string;
  /** Icon when live. Default Unplug. */
  liveIcon?: React.ReactNode;
  /** Disables the idle action (e.g. empty URL). Never disables Cancel/Disconnect. */
  disabled?: boolean;
  /**
   * Why the action is disabled (idle state only). While `disabled`, the button
   * stays focusable (`aria-disabled`) so the reason reaches keyboard and
   * screen-reader users as its description, and shows as a hover hint.
   */
  disabledReason?: string;
  /** Accessible names per state; default to the visible label + protocol noun. */
  ariaLabel?: Partial<Record<PrimaryActionState, string>>;
  className?: string;
  'data-testid'?: string;
}

export function PrimaryAction({
  state,
  label,
  icon,
  shortcut,
  onAction,
  onCancel,
  onDisconnect,
  busyLabel,
  liveLabel = 'Disconnect',
  liveIcon,
  disabled,
  disabledReason,
  ariaLabel,
  className,
  'data-testid': testId,
}: PrimaryActionProps) {
  const reasonId = useId();
  if (state === 'live') {
    return (
      <Button
        type="button"
        variant="outline"
        size="cta"
        onClick={onDisconnect}
        disabled={!onDisconnect}
        aria-label={ariaLabel?.live ?? liveLabel}
        data-state="live"
        data-testid={testId}
        className={cn(
          'shrink-0 select-none border-danger/50 text-danger hover:bg-danger/10 hover:border-danger',
          className
        )}
      >
        {liveIcon ?? <Unplug aria-hidden="true" />}
        <span>{liveLabel}</span>
      </Button>
    );
  }

  if (state === 'busy') {
    const canCancel = !!onCancel;
    const text = canCancel ? 'Cancel' : (busyLabel ?? 'Working…');
    return (
      <Button
        type="button"
        variant="cta"
        size="cta"
        onClick={onCancel}
        disabled={!canCancel}
        aria-label={ariaLabel?.busy ?? text}
        aria-busy="true"
        data-state="busy"
        data-testid={testId}
        className={cn('shrink-0 select-none', className)}
      >
        <Loader2 className="animate-spin" aria-hidden="true" />
        <span>{text}</span>
      </Button>
    );
  }

  // A natively disabled <button> can't take focus or show a title, so with a
  // reason it stays focusable and is marked aria-disabled instead. The tree is
  // the same either way, so the button isn't remounted when the URL changes.
  const blocked = !!disabled;
  const explained = blocked && !!disabledReason;
  return (
    <>
      <Button
        type="button"
        variant="cta"
        size="cta"
        onClick={blocked ? undefined : onAction}
        disabled={blocked && !explained}
        aria-disabled={explained || undefined}
        aria-describedby={explained ? reasonId : undefined}
        title={explained ? disabledReason : undefined}
        aria-label={ariaLabel?.idle ?? label}
        data-state="idle"
        data-testid={testId}
        className={cn(
          'shrink-0 select-none',
          explained && 'cursor-not-allowed opacity-50 hover:brightness-100',
          className
        )}
      >
        {icon}
        <span>{label}</span>
        {shortcut && (
          // Plain dimmed text on the fill: a bordered chip on blue is a box in a box.
          <Kbd
            size="xs"
            className="ml-0.5 min-w-0 border-0 bg-transparent px-0 text-sp-10 font-normal text-white/70"
            aria-hidden="true"
          >
            {shortcut}
          </Kbd>
        )}
      </Button>
      {explained && (
        <span id={reasonId} className="sr-only">
          {disabledReason}
        </span>
      )}
    </>
  );
}
PrimaryAction.displayName = 'PrimaryAction';
