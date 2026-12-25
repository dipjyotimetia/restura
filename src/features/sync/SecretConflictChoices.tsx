import type { ReconcileChoice, ReconcileConflict } from '@shared/sync/engine-reconcile';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

/**
 * Keep local / take remote per item for a pull that would change (or remove)
 * items holding secrets on this device, plus keep-all / take-all, as merge
 * tools do. Taking the remote version keeps those secrets, except the ones the
 * conflict names: they would go somewhere else than before.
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
        These items hold secrets on this device and were changed or removed in the bucket. Take
        remote brings the changes in and keeps your secrets where nothing about them changed. Keep
        local undoes the other person’s changes to the item, for everyone, with your next sync.
      </p>
      <ul className="grid gap-1">
        {conflicts.map((conflict) => {
          const removed = conflict.kind === 'removed';
          const options: Array<[ReconcileChoice, string]> = removed
            ? [
                ['remote', `Accept removal of ${conflict.label}`],
                ['local', `Keep local copy of ${conflict.label}`],
              ]
            : [
                ['remote', `Take remote for ${conflict.label}`],
                ['local', `Keep local for ${conflict.label}`],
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
                        : 'Keep local (undoes the remote change)'
                      : removed
                        ? 'Accept removal'
                        : conflict.blanks.length === 0
                          ? 'Take remote (your secrets stay)'
                          : `Take remote (enter again: ${conflict.blanks.join(', ')})`}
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
        <Button size="sm" variant="outline" onClick={() => all('remote')}>
          Take all remote
        </Button>
        <Button size="sm" variant="outline" onClick={() => all('local')}>
          Keep all local
        </Button>
      </div>
    </fieldset>
  );
}
