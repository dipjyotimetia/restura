import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { HelpTip } from '@/components/ui/spatial';

const LABEL = 'Send unredacted to cloud providers';

/**
 * Consent to send a prompt with secrets in it. The same control and wording in
 * the Playground, Evals, Arena and agent suites.
 */
export function SendUnredactedField({
  id,
  checked,
  disabled = false,
  onChange,
  scope,
}: {
  /** Also the test id. */
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  /** Where the choice is kept, when that is worth knowing. */
  scope?: string;
}) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        className="mt-0.5"
        data-testid={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <div>
        <div className="flex items-center gap-1">
          <Label htmlFor={id} className="text-sp-12 text-sp-text">
            {LABEL}
          </Label>
          <HelpTip label={LABEL}>
            Providers on this machine or your local network are never checked. A local provider at a
            public address is.{scope ? ` ${scope}` : ''}
          </HelpTip>
        </div>
        <p className="text-sp-11 text-sp-muted">
          When on, secrets in a prompt reach the provider. When off, a prompt with a secret is
          refused.
        </p>
      </div>
    </div>
  );
}
