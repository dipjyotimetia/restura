import { supportsBatch } from '@shared/protocol/ai/batch';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { HelpTip } from '@/components/ui/spatial';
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
    <div className="flex items-start gap-2">
      <Checkbox
        id="eval-batch"
        className="mt-0.5"
        checked={checked}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <div className="space-y-0.5">
        <div className="flex items-center gap-1">
          <Label htmlFor="eval-batch" className="text-sp-12 text-sp-text">
            Batch mode (half price, slower)
          </Label>
          <HelpTip label="batch mode">
            Anthropic and OpenAI models answer usually within an hour, and at most in 24 hours.
            Judges and other models run as usual.
          </HelpTip>
        </div>
        <p className="text-sp-11 text-sp-muted">
          Keep Restura open until the run ends. If you close it, the batch goes on at the provider
          and you are billed for it.
        </p>
        {checked && live.length > 0 && (
          <p className="text-sp-11 text-sp-muted">
            {live.length} selected {live.length === 1 ? 'model has' : 'models have'} no batch mode
            and will run as usual.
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
