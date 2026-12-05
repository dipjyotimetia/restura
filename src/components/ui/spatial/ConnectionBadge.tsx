import type * as React from 'react';
import { cn } from '@/lib/shared/utils';

/**
 * Shared connection/health status badge used by every stateful protocol client
 * (WebSocket, Socket.IO, SSE, Kafka, MQTT, MCP, …). A dot + label pill whose
 * tint comes from the semantic status tokens in globals.css (@theme). Extracted
 * so the per-client badges stay in lockstep instead of drifting (see the
 * StatusPill sibling, which is the numeric HTTP-status variant).
 *
 * Prefer `ConnectionStatusBadge` (status-driven, canonical sentence-case labels)
 * over hand-picking `tone` + `label`.
 *
 * The badge is deliberately NOT a live region: connection changes are announced
 * once by `useConnectionStatusAnnouncements`, so an `aria-live` here would make
 * screen readers announce every transition twice.
 */
export type ConnectionTone = 'success' | 'warning' | 'danger' | 'neutral';

const TONE: Record<ConnectionTone, { color: string; bg: string; glow: string }> = {
  success: {
    color: 'var(--color-success)',
    bg: 'color-mix(in srgb, var(--color-success) 16%, transparent)',
    glow: '0 0 8px color-mix(in srgb, var(--color-success) 35%, transparent)',
  },
  warning: {
    color: 'var(--color-warning)',
    bg: 'color-mix(in srgb, var(--color-warning) 16%, transparent)',
    glow: '0 0 8px color-mix(in srgb, var(--color-warning) 35%, transparent)',
  },
  danger: {
    color: 'var(--color-danger)',
    bg: 'color-mix(in srgb, var(--color-danger) 16%, transparent)',
    glow: '0 0 8px color-mix(in srgb, var(--color-danger) 35%, transparent)',
  },
  neutral: {
    color: 'var(--color-neutral)',
    bg: 'color-mix(in srgb, var(--color-neutral) 16%, transparent)',
    glow: 'none',
  },
};

export interface ConnectionBadgeProps
  extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
  tone: ConnectionTone;
  label: string;
}

export function ConnectionBadge({ tone, label, className, style, ...props }: ConnectionBadgeProps) {
  const t = TONE[tone];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 h-7 px-2.5 font-mono font-bold text-sp-11 rounded-sp-btn whitespace-nowrap',
        className
      )}
      style={{ color: t.color, background: t.bg, boxShadow: t.glow, ...style }}
      {...props}
    >
      <span aria-hidden="true">●</span>
      {label}
    </span>
  );
}
ConnectionBadge.displayName = 'ConnectionBadge';

/** Every connection lifecycle state a protocol client can be in. */
export type ConnectionStatusKind =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'
  | 'streaming'
  | 'ended';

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
