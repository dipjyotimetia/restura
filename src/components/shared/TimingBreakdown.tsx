import { HelpTip, WaterfallBar } from '@/components/ui/spatial';
import { SEGMENT_HELP, type TimingSegment } from '@/lib/shared/responseTimingSegments';
import { formatTime } from '@/lib/shared/utils';

/** Timeline tab: the waterfall plus one row per phase with its duration. */
export function TimingBreakdown({ segments }: { segments: TimingSegment[] }) {
  return (
    <div className="space-y-3">
      <WaterfallBar segments={segments} width="100%" height={12} />
      <dl className="space-y-1.5">
        {segments.map((s) => (
          <div key={s.label} className="flex items-center gap-2 text-sp-12">
            <span aria-hidden="true" className="size-2 shrink-0" style={{ background: s.color }} />
            <dt className="text-sp-text">{s.label}</dt>
            {SEGMENT_HELP[s.label] && <HelpTip label={s.label}>{SEGMENT_HELP[s.label]}</HelpTip>}
            <dd className="ml-auto font-mono text-sp-muted tabular-nums">
              {s.ms < 1 ? '<1ms' : formatTime(s.ms)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
