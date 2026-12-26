import { HelpTip } from '@/components/ui/spatial';
import { ASSUMED_OUTPUT_TOKENS, type CostEstimate, formatCostEstimate } from '../lib/costEstimate';

/** What a run will cost, beside the button that starts it. */
export function CostEstimateLine({ estimate, testId }: { estimate: CostEstimate; testId: string }) {
  return (
    <div className="flex items-center gap-1 text-sp-12 text-sp-muted">
      <p data-testid={testId}>{formatCostEstimate(estimate)}</p>
      <HelpTip label="estimated cost">
        An estimate that assumes replies of about {ASSUMED_OUTPUT_TOKENS} tokens.
      </HelpTip>
    </div>
  );
}
