import { isIncompleteStop, type StopReason, stopReasonLabel } from '@shared/protocol/ai/types';

const SHORT_LABEL: Partial<Record<StopReason, string>> = {
  max_tokens: 'Cut off',
  refusal: 'Refused',
  content_filter: 'Filtered',
};

/** Marks an answer that was cut off, refused or filtered. Nothing for a normal end. */
export function CompletionBadge({ stopReason }: { stopReason?: StopReason | undefined }) {
  if (stopReason === undefined || !isIncompleteStop(stopReason)) return null;
  return (
    <span
      className="shrink-0 rounded-sp-chip bg-warning/15 px-1.5 py-0.5 text-sp-11 text-warning"
      title={stopReasonLabel(stopReason)}
    >
      {SHORT_LABEL[stopReason] ?? stopReasonLabel(stopReason)}
    </span>
  );
}
