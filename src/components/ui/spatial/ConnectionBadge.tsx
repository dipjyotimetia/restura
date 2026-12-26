import type * as React from 'react';
import { cn } from '@/lib/shared/utils';

/**
 * Shared connection/health status badge used by every stateful protocol client
 * (WebSocket, Socket.IO, SSE, Kafka, MQTT, MCP, …). A dot and a label
 * in the semantic status colour, with no fill: being connected or not is the
 * ordinary state, not an exception. (StatusPill is the numeric HTTP-status one.)
 *
 * Prefer `ConnectionStatusBadge` (status-driven, canonical sentence-case labels)
 * over hand-picking `tone` + `label`.
 *
 * The badge is deliberately NOT a live region: connection changes are announced
 * once by `useConnectionStatusAnnouncements`, so an `aria-live` here would make
 * screen readers announce every transition twice.
 */
export type ConnectionTone = 'success' | 'warning' | 'danger' | 'neutral';

const TONE: Record<ConnectionTone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-sp-muted',
};

export interface ConnectionBadgeProps
  extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
  tone: ConnectionTone;
  label: string;
}

export function ConnectionBadge({ tone, label, className, ...props }: ConnectionBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 h-control-sm px-1 font-sans font-medium text-sp-12 whitespace-nowrap',
        TONE[tone],
        className
      )}
      {...props}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {label}
    </span>
  );
}
ConnectionBadge.displayName = 'ConnectionBadge';

/** Every connection lifecycle state a protocol client can be in. */
export type ConnectionStatusKind =
  'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error' | 'streaming' | 'ended';

export interface ConnectionStatusOptions {
  /** Current reconnect attempt (1-based); shown as "Reconnecting (n/m)". */
  attempt?: number | undefined;
  /** Maximum reconnect attempts; shown with `attempt`. */
  maxAttempts?: number | undefined;
}

/**
 * The one canonical status → {label, tone} map. Sentence case everywhere so
 * the same state reads the same in every protocol.
 */
export function connectionStatusPresentation(
  status: ConnectionStatusKind,
  options: ConnectionStatusOptions = {}
): { label: string; tone: ConnectionTone } {
  switch (status) {
    case 'connected':
      return { label: 'Connected', tone: 'success' };
    case 'streaming':
      return { label: 'Streaming', tone: 'success' };
    case 'connecting':
      return { label: 'Connecting', tone: 'warning' };
    case 'reconnecting': {
      const { attempt, maxAttempts } = options;
      const suffix =
        attempt !== undefined && maxAttempts !== undefined
          ? ` (${attempt}/${maxAttempts})`
          : attempt !== undefined
            ? ` (${attempt})`
            : '';
      return { label: `Reconnecting${suffix}`, tone: 'warning' };
    }
    case 'error':
      return { label: 'Error', tone: 'danger' };
    case 'ended':
      return { label: 'Ended', tone: 'neutral' };
    default:
      return { label: 'Disconnected', tone: 'neutral' };
  }
}

export interface ConnectionStatusBadgeProps
  extends Omit<ConnectionBadgeProps, 'tone' | 'label'>,
    ConnectionStatusOptions {
  status: ConnectionStatusKind;
  /** Optional override, e.g. a protocol-specific error title. */
  label?: string;
}

export function ConnectionStatusBadge({
  status,
  attempt,
  maxAttempts,
  label,
  ...props
}: ConnectionStatusBadgeProps) {
  const p = connectionStatusPresentation(status, { attempt, maxAttempts });
  return <ConnectionBadge tone={p.tone} label={label ?? p.label} data-status={status} {...props} />;
}
ConnectionStatusBadge.displayName = 'ConnectionStatusBadge';
