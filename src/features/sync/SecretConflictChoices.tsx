import type { ReconcileChoice, ReconcileConflict } from '@shared/sync/engine-reconcile';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

/**
 * Keep local / take remote per item for a pull that would change (or remove)
 * items holding secrets on this device, plus keep-all / take-all, as merge
 * tools do. Restura never moves a local secret onto a changed item, so taking
 * the remote version leaves its secret fields blank.
 */
export function SecretConflictChoices({
  conflicts,
  onApply,
}: {
  conflicts: ReconcileConflict[];
  onApply: (choices: Record<string, ReconcileChoice>) => void;
}) {
  const [choices, setChoices] = useState<Record<string, ReconcileChoice>>({});
  const all = (choice: ReconcileChoice) =>
    onApply(Object.fromEntries(conflicts.map((c) => [c.id, choice])));
  const complete = conflicts.every((c) => choices[c.id] !== undefined);

  return (
    <fieldset
      className="grid gap-2 rounded-sp-btn border p-2 text-xs"
      aria-label="Secret conflicts"
    >
      <p>
        These items hold secrets on this device and were changed or removed in the bucket. Restura
        never moves a local secret onto a changed item: keep your local version, or take the remote
        one and re-enter its secrets.
      </p>
      <ul className="grid gap-1">
        {conflicts.map((conflict) => {
          const removed = conflict.kind === 'removed';
          const options: Array<[ReconcileChoice, string]> = removed
            ? [
                ['local', `Keep local copy of ${conflict.label}`],
                ['remote', `Accept removal of ${conflict.label}`],
              ]
            : [
                ['local', `Keep local for ${conflict.label}`],
                ['remote', `Take remote for ${conflict.label}`],
              ];
          // Conflict ids escape names already; encode again so the radio name
          // is a plain token unique per conflict (twin labels never share one).
          const radioName = encodeURIComponent(conflict.id);
          return (
            <li key={conflict.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{conflict.label}</span>
              <span className="text-muted-foreground">
                {removed ? 'renamed, moved or removed remotely' : 'changed remotely'}
              </span>
              <div
                role="radiogroup"
                aria-label={`Choice for ${conflict.label}`}
                className="flex flex-wrap items-center gap-2"
              >
                {options.map(([choice, label]) => (
                  <label key={choice} className="flex items-center gap-1">
                    <input
                      type="radio"
                      name={radioName}
                      aria-label={label}
                      checked={choices[conflict.id] === choice}
                      onChange={() => setChoices((prev) => ({ ...prev, [conflict.id]: choice }))}
                    />
                    {choice === 'local'
                      ? removed
                        ? 'Keep local copy'
                        : 'Keep local'
                      : removed
                        ? 'Accept removal'
                        : 'Take remote (secrets blank)'}
                  </label>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!complete} onClick={() => onApply(choices)}>
          Apply choices
        </Button>
        <Button size="sm" variant="outline" onClick={() => all('local')}>
          Keep all local
        </Button>
        <Button size="sm" variant="outline" onClick={() => all('remote')}>
          Take all remote
        </Button>
      </div>
    </fieldset>
  );
}
