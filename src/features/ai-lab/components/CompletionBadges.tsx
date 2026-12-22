import { isIncompleteStop, type StopReason, stopReasonLabel } from '@shared/protocol/ai/types';
import { cn } from '@/lib/shared/utils';

const SHORT_LABEL: Partial<Record<StopReason, string>> = {
  max_tokens: 'Cut off',
  refusal: 'Refused',
  content_filter: 'Filtered',
};

/**
 * Small chips for how a model call ended: a cut-off, refused or filtered
 * answer, and how many prompt tokens came from the provider's cache. Renders
 * nothing for a normal end of turn with no cache hit.
 */
export function CompletionBadges({
  stopReason,
  cacheReadTokens,
  className,
}: {
  stopReason?: StopReason | undefined;
  cacheReadTokens?: number | undefined;
  className?: string;
}) {
  const incomplete = stopReason !== undefined && isIncompleteStop(stopReason);
  const cached = cacheReadTokens !== undefined && cacheReadTokens > 0;
  if (!incomplete && !cached) return null;
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-1', className)}>
      {incomplete && stopReason ? (
        <span
          className="shrink-0 rounded-sp-chip bg-warning/15 px-1.5 py-0.5 text-sp-11 text-warning"
          title={stopReasonLabel(stopReason)}
        >
          {SHORT_LABEL[stopReason] ?? stopReasonLabel(stopReason)}
        </span>
      ) : null}
      {cached ? (
        <span
          className="shrink-0 rounded-sp-chip bg-sp-hover px-1.5 py-0.5 text-sp-11 text-sp-muted"
          title={`${cacheReadTokens.toLocaleString()} prompt tokens were read from the provider cache`}
        >
          {formatCached(cacheReadTokens)} cached
        </span>
      ) : null}
    </span>
  );
}

function formatCached(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  if (tokens >= 1_000) return `${Number((tokens / 1_000).toFixed(1))}K`;
  return String(tokens);
}
