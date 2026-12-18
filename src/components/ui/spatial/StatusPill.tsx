import type * as React from 'react';
import { cn } from '@/lib/shared/utils';

type StatusTone = 'success' | 'info' | 'danger' | 'neutral';

function toneFor(status: number, failed: boolean): StatusTone {
  if (failed) return 'danger';
  if (status >= 200 && status <= 299) return 'success';
  if (status >= 300 && status <= 399) return 'info';
  if (status >= 400) return 'danger';
  return 'neutral';
}

function pickColor(tone: StatusTone): { color: string; bg: string; glow: string } {
  if (tone === 'success') {
    return {
      color: 'var(--color-success)',
      bg: 'color-mix(in srgb, var(--color-success) 16%, transparent)',
      glow: '0 0 8px color-mix(in srgb, var(--color-success) 45%, transparent)',
    };
  }
  if (tone === 'info') {
    return {
      color: 'var(--color-info)',
      bg: 'color-mix(in srgb, var(--color-info) 16%, transparent)',
      glow: '0 0 8px color-mix(in srgb, var(--color-info) 45%, transparent)',
    };
  }
  if (tone === 'danger') {
    return {
      // Tinted toward the text colour: pure danger red on its own tint is under 4.5:1.
      color: 'color-mix(in srgb, var(--color-danger) 75%, var(--sp-text))',
      bg: 'color-mix(in srgb, var(--color-danger) 18%, transparent)',
      glow: '0 0 8px color-mix(in srgb, var(--color-danger) 45%, transparent)',
    };
  }
  return {
    color: 'var(--color-neutral)',
    bg: 'color-mix(in srgb, var(--color-neutral) 16%, transparent)',
    glow: 'none',
  };
}

export interface StatusPillProps extends React.HTMLAttributes<HTMLSpanElement> {
  status: number;
  text?: string;
  showGlow?: boolean;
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
  showGlow = true,
  failureLabel,
  className,
  style,
  ref,
  ...props
}: StatusPillProps) {
  const failed = status === 0 && Boolean(failureLabel);
  const tone = toneFor(status, failed);
  const { color, bg, glow } = pickColor(tone);
  return (
    <span
      ref={ref}
      data-tone={tone}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 h-7 px-2.5 font-mono font-bold text-sp-12 tabular-nums whitespace-nowrap rounded-sp-btn',
        className
      )}
      style={{
        color,
        background: bg,
        boxShadow: showGlow ? glow : undefined,
        ...style,
      }}
      {...props}
    >
      <span aria-hidden="true">●</span>
      {failed ? (
        <span className="font-sans">{failureLabel}</span>
      ) : (
        <>
          <span>{status}</span>
          {text && <span className="font-normal">{text}</span>}
        </>
      )}
    </span>
  );
}
StatusPill.displayName = 'StatusPill';
