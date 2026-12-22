import { supportsBatch } from '@shared/protocol/ai/batch';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import type { AiLabProviderConfig, ModelRef } from '../types';

/**
 * Batch mode: Anthropic and OpenAI models answer through their batch APIs at
 * half price, after minutes to hours. Says which selected models still run
 * live, and why batch mode can't be used when a scorer rules it out.
 */
export function BatchModeToggle({
  checked,
  blocker,
  models,
  providers,
  onChange,
}: {
  checked: boolean;
  blocker: string | null;
  models: ModelRef[];
  providers: Record<string, AiLabProviderConfig>;
  onChange: (checked: boolean) => void;
}) {
  const live = models.filter((m) => !supportsBatch(providers[m.providerConfigId]?.provider));
  return (
    <div className="mt-3 flex items-start gap-2">
      <Checkbox
        id="eval-batch"
        className="mt-px"
        checked={checked}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <div className="space-y-0.5">
        <Label htmlFor="eval-batch" className="block leading-4 text-sp-12 text-sp-text">
          Batch mode (half price, slower)
        </Label>
        <p className="text-sp-11 text-sp-dim">
          Anthropic and OpenAI models answer through their batch APIs, usually within an hour and at
          most 24 hours. Keep Restura open until the run finishes: a closed app leaves the batch
          running at the provider, and you are billed for what it answers. Judges run live.
        </p>
        {checked && live.length > 0 && (
          <p className="text-sp-11 text-sp-muted">
            {live.length} selected {live.length === 1 ? 'model has' : 'models have'} no batch API
            and will run live.
          </p>
        )}
        {checked && blocker && (
          <p role="alert" className="text-sp-11 text-destructive">
            {blocker}
          </p>
        )}
      </div>
    </div>
  );
}
