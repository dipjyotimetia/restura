import { describeWarning } from '@/components/shared/ImportStatusBanner';
import { Button } from '@/components/ui/button';
import type {
  EnvironmentImportResult,
  ImportResult,
  ImportWarning,
} from '@/features/collections/lib/importers';
import { occurrenceKeys } from '@/lib/shared/occurrenceKeys';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { countFolders, countRequests } from '../lib/countRequests';
import { ImportClashChoice, type NameClashChoice, updateTarget } from './ImportClashChoice';

const REVIEW_WARNING_PREVIEW = 5;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** "12 requests in 3 folders" — the whole tree, not just the top level. */
function describeImportSize(items: Parameters<typeof countRequests>[0]): string {
  const requests = plural(countRequests(items), 'request');
  const folders = countFolders(items);
  return folders > 0 ? `${requests} in ${plural(folders, 'folder')}` : requests;
}

interface ImportPendingReviewProps {
  outcome:
    | ImportResult
    | ({ kind: 'environment-only' } & Pick<
        EnvironmentImportResult,
        'environment' | 'droppedSecretKeys' | 'scope'
      >);
  /** Detected-format label, when the format was auto-detected. */
  formatName: string | undefined;
  warnings: readonly ImportWarning[];
  /** Names of the collections already in the workspace (for the name-clash choice). */
  existingNames: readonly string[];
  clashChoice: NameClashChoice;
  onClashChoiceChange: (choice: NameClashChoice) => void;
  confirming: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The "Review before importing" card: what will be imported (whole-tree
 * counts), the warnings it carries and, when it is here already, what to do
 * with the existing collection.
 */
export function ImportPendingReview({
  outcome,
  formatName,
  warnings,
  existingNames,
  clashChoice,
  onClashChoiceChange,
  confirming,
  onConfirm,
  onCancel,
}: ImportPendingReviewProps) {
  const isUpdate = updateTarget(clashChoice) !== undefined;
  // An update closes the dialog, so nothing is listed after it.
  const shownWarnings = isUpdate ? warnings : warnings.slice(0, REVIEW_WARNING_PREVIEW);
  return (
    <section className="rounded-sp-btn bg-sp-active p-4" aria-label="Import preview">
      <div className="sp-label">Review before importing</div>
      {formatName && <p className="mt-1 text-sp-12 text-sp-muted">Detected format: {formatName}</p>}
      {'kind' in outcome ? (
        <>
          {outcome.scope === 'globals' ? (
            <GlobalsSummary variables={outcome.environment.variables} />
          ) : (
            <p className="mt-1 text-sp-12 text-sp-text">
              Environment: <strong>{outcome.environment.name}</strong>
            </p>
          )}
          {outcome.droppedSecretKeys.length > 0 && (
            <p className="mt-1 text-sp-12 text-warning">
              Secret values are not imported in the browser. Re-enter after import:{' '}
              {outcome.droppedSecretKeys.join(', ')}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="mt-1 text-sp-12 text-sp-text">
            <strong>{outcome.collection.name}</strong>,{' '}
            {describeImportSize(outcome.collection.items)}
          </p>
          <ImportClashChoice
            imported={outcome.collection}
            existingNames={existingNames}
            choice={clashChoice}
            onChange={onClashChoiceChange}
          />
          <p className="mt-1 text-sp-12 text-sp-muted">
            Importing does not run any scripts or send any requests.
          </p>
        </>
      )}
      {warnings.length > 0 && (
        <div className="mt-2 text-sp-12 text-sp-muted">
          <p>
            {warnings.length} {warnings.length === 1 ? 'warning' : 'warnings'}
          </p>
          <ul className="mt-1 max-h-32 overflow-y-auto space-y-0.5 pr-1">
            {occurrenceKeys(shownWarnings.map(describeWarning), String).map(([key, text]) => (
              <li key={key} className="flex gap-2">
                <span>{text}</span>
              </li>
            ))}
            {warnings.length > shownWarnings.length && (
              <li>And {warnings.length - shownWarnings.length} more, listed after import</li>
            )}
          </ul>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={onConfirm} disabled={confirming}>
          {isUpdate ? 'Update collection' : 'Confirm import'}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

/** How many globals are added, and which existing ones get another value. */
function GlobalsSummary({
  variables,
}: {
  variables: ReadonlyArray<{ key: string; value: string }>;
}) {
  const existing = useGlobalsStore((s) => s.vars);
  const replaced = variables.filter(
    ({ key, value }) => Object.hasOwn(existing, key) && existing[key] !== value
  );
  return (
    <>
      <p className="mt-1 text-sp-12 text-sp-text">
        <strong>{plural(variables.length, 'global variable')}</strong>, added to Globals for every
        request
      </p>
      {replaced.length > 0 && (
        <p className="mt-1 text-sp-12 text-warning">
          Replaces the current value of: {replaced.map(({ key }) => key).join(', ')}
        </p>
      )}
    </>
  );
}
