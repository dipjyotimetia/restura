import { describeWarning } from '@/components/shared/ImportStatusBanner';
import { Button } from '@/components/ui/button';
import type {
  EnvironmentImportResult,
  ImportResult,
  ImportWarning,
} from '@/features/collections/lib/importers';
import { useCollectionNameIsBucketSynced } from '@/features/sync/useCollectionNameIsBucketSynced';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { countFolders, countRequests } from '../lib/countRequests';
import { uniqueName } from '../lib/names';

const REVIEW_WARNING_PREVIEW = 5;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** "12 requests in 3 folders" — the whole tree, not just the top level. */
function describeImportSize(items: Parameters<typeof countRequests>[0]): string {
  const requests = plural(countRequests(items), 'request');
  const folders = countFolders(items);
  return folders > 0 ? `${requests} in ${plural(folders, 'folder')}` : requests;
}

export type NameClashChoice = 'keep-both' | 'replace';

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
 * counts), the warnings it carries, and — on a name clash — whether to keep
 * both (auto-suffixed) or replace the existing collection.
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
  // Replacing a bucket-synced collection unbinds it (deleteCollectionWithCleanup): say so.
  const clashIsBucketSynced = useCollectionNameIsBucketSynced(
    'collection' in outcome ? outcome.collection.name : undefined
  );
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
          {existingNames.includes(outcome.collection.name) && (
            <fieldset className="mt-2 text-sp-12">
              <legend className="mb-1 text-warning">
                A collection named "{outcome.collection.name}" already exists
              </legend>
              <label className="flex items-center gap-2 text-sp-text">
                <input
                  type="radio"
                  name="import-name-clash"
                  checked={clashChoice === 'keep-both'}
                  onChange={() => onClashChoiceChange('keep-both')}
                />
                Keep both (import as "{uniqueName(outcome.collection.name, [...existingNames])}")
              </label>
              <label className="mt-1 flex items-center gap-2 text-sp-text">
                <input
                  type="radio"
                  name="import-name-clash"
                  checked={clashChoice === 'replace'}
                  onChange={() => onClashChoiceChange('replace')}
                />
                Replace the existing collection (its linked workflows are removed)
              </label>
              {clashIsBucketSynced && (
                <p className="mt-1 text-sp-muted">
                  The existing collection is synced to a bucket: replacing it disconnects it and
                  removes its stored bucket credentials on this device. The bucket is not changed.
                </p>
              )}
            </fieldset>
          )}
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
            {withStableKeys(warnings.slice(0, REVIEW_WARNING_PREVIEW).map(describeWarning)).map(
              ({ key, text }) => (
                <li key={key} className="flex gap-2">
                  <span>{text}</span>
                </li>
              )
            )}
            {warnings.length > REVIEW_WARNING_PREVIEW && (
              <li>And {warnings.length - REVIEW_WARNING_PREVIEW} more, listed after import</li>
            )}
          </ul>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={onConfirm} disabled={confirming}>
          Confirm import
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

/** Keys from the text itself; repeats get an occurrence suffix so keys stay unique. */
function withStableKeys(texts: readonly string[]): Array<{ key: string; text: string }> {
  const seen = new Map<string, number>();
  return texts.map((text) => {
    const n = (seen.get(text) ?? 0) + 1;
    seen.set(text, n);
    return { key: n === 1 ? text : `${text}#${n}`, text };
  });
}
