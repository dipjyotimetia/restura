import { StatusPill } from '@/components/ui/spatial';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { describeHttpStatus } from '@/lib/shared/httpStatus';

/**
 * Response status pill with a plain-language explanation on hover/focus. A
 * request that got no response (status 0) shows `failureLabel` — the classified
 * error title — in the danger tone instead of a grey "0".
 */
export function ResponseStatus({
  status,
  statusText,
  failureLabel,
}: {
  status: number;
  statusText: string;
  failureLabel?: string | undefined;
}) {
  const pill = (
    <StatusPill
      data-testid="status-pill"
      status={status}
      text={statusText}
      failureLabel={failureLabel}
    />
  );
  const explanation = describeHttpStatus(status);
  if (!explanation) return pill;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Focusable so keyboard users get the explanation too. */}
        <span
          tabIndex={0}
          className="rounded-sp-btn focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
        >
          {pill}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{explanation}</TooltipContent>
    </Tooltip>
  );
}
