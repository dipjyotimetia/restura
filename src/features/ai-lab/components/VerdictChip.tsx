import { Check } from 'lucide-react';

/**
 * Whether a result passed. Passing is the default, so it is a quiet check mark;
 * only a failure gets a filled badge.
 */
export function VerdictChip({
  passed,
  notEvaluated,
}: {
  passed: boolean;
  notEvaluated?: boolean | undefined;
}) {
  if (notEvaluated) return <span className="shrink-0 text-sp-11 text-sp-muted">Not scored</span>;
  if (passed) {
    return (
      <span className="inline-flex shrink-0 text-sp-muted">
        <Check className="size-3.5" aria-hidden="true" />
        <span className="sr-only">Passed</span>
      </span>
    );
  }
  return (
    <span className="shrink-0 rounded-sp-chip bg-destructive/15 px-1.5 py-0.5 text-sp-11 font-medium text-destructive">
      Failed
    </span>
  );
}
