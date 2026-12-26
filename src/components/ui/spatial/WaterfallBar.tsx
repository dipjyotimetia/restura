import { cn } from '@/lib/shared/utils';

export interface WaterfallSegment {
  label: string;
  ms: number;
  color: string;
}

export interface WaterfallBarProps {
  segments: ReadonlyArray<WaterfallSegment>;
  width?: number | string;
  height?: number;
  className?: string;
}

export function WaterfallBar({ segments, width = 220, height = 8, className }: WaterfallBarProps) {
  const total = segments.reduce((s, x) => s + x.ms, 0);
  if (total <= 0) {
    return <div className={cn('bg-sp-surface-lo', className)} style={{ width, height }} />;
  }
  return (
    <div
      role="img"
      aria-label={`Timing waterfall: ${segments.map((s) => `${s.label} ${s.ms}ms`).join(', ')}`}
      className={cn('flex overflow-hidden', className)}
      style={{ width, height }}
    >
      {segments.map((s) => (
        <div
          key={s.label}
          title={`${s.label}: ${s.ms} ms`}
          style={{
            width: `${(s.ms / total) * 100}%`,
            background: s.color,
          }}
        />
      ))}
    </div>
  );
}
