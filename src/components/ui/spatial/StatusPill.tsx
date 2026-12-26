import type * as React from 'react';
import { cn } from '@/lib/shared/utils';
import { onTintText } from './tint';

type StatusTone = 'success' | 'info' | 'danger' | 'neutral';

function toneFor(status: number, failed: boolean): StatusTone {
  if (failed) return 'danger';
  if (status >= 200 && status <= 299) return 'success';
  if (status >= 300 && status <= 399) return 'info';
  if (status >= 400) return 'danger';
  return 'neutral';
}

// Flat tint: colour carries the status, the shape stays quiet.
function pickColor(tone: StatusTone): { color: string; bg: string } {
  if (tone === 'success') {
    return {
      color: 'var(--color-success)',
      bg: 'color-mix(in srgb, var(--color-success) 12%, transparent)',
    };
  }
  if (tone === 'info') {
    return {
      color: 'var(--color-info)',
      bg: 'color-mix(in srgb, var(--color-info) 12%, transparent)',
    };
  }
  if (tone === 'danger') {
    return {
      color: onTintText('var(--color-danger)'),
      bg: 'color-mix(in srgb, var(--color-danger) 12%, transparent)',
    };
  }
  return {
    color: 'var(--color-neutral)',
    bg: 'color-mix(in srgb, var(--color-neutral) 12%, transparent)',
  };
}

export interface StatusPillProps extends React.HTMLAttributes<HTMLSpanElement> {
  status: number;
  text?: string;
  /**
   * For a request that got no HTTP response (status 0): the classified failure
   * ("Connection refused"). Shown in the danger tone in place of a bare "0".
   */
  failureLabel?: string | undefined;
  ref?: React.Ref<HTMLSpanElement>;
}

export function StatusPill({
  status,
  text,
  failureLabel,
  className,
  style,
  ref,
  ...props
}: StatusPillProps) {
  const failed = status === 0 && Boolean(failureLabel);
  // Some servers and proxies send "<none>" where the reason is missing.
  const reason = text === '<none>' ? '' : text;
  const tone = toneFor(status, failed);
  const { color, bg } = pickColor(tone);
  return (
    <span
      ref={ref}
      data-tone={tone}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 h-control-sm px-2 font-mono font-semibold text-sp-12 tabular-nums whitespace-nowrap rounded-sp-btn',
        className
      )}
      style={{
        color,
        background: bg,
        ...style,
      }}
      {...props}
    >
      {failed ? (
        <span className="font-sans">{failureLabel}</span>
      ) : (
        <>
          <span>{status}</span>
          {reason && <span className="font-normal">{reason}</span>}
        </>
      )}
    </span>
  );
}
StatusPill.displayName = 'StatusPill';
