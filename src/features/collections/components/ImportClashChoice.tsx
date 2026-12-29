import { type ReactNode, useMemo } from 'react';
import { useCollectionNameIsBucketSynced } from '@/features/sync/useCollectionNameIsBucketSynced';
import { occurrenceKeys } from '@/lib/shared/occurrenceKeys';
import { plural } from '@/lib/shared/plural';
import { cn } from '@/lib/shared/utils';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection } from '@/types';
import { uniqueName } from '../lib/names';
import { updatableCollections } from '../lib/openapiUpdate/applyOpenApiUpdate';
import { readOpenApiImport } from '../lib/openapiUpdate/importedRequest';
import { type OpenApiUpdate, updateFromOpenApi } from '../lib/openapiUpdate/openapiUpdate';

export type NameClashChoice = 'keep-both' | 'replace' | `update:${string}`;

/** The collection that the choice updates, if that is the choice. */
export const updateTarget = (choice: NameClashChoice): string | undefined =>
  choice.startsWith('update:') ? choice.slice('update:'.length) : undefined;

interface ImportClashChoiceProps {
  imported: Collection;
  /** Names of the collections already in the workspace. */
  existingNames: readonly string[];
  choice: NameClashChoice;
  onChange: (choice: NameClashChoice) => void;
}

/**
 * What to do with a collection that is here already: keep both, replace it or,
 * for an OpenAPI spec, update it. Update shows what it does before it is confirmed.
 */
export function ImportClashChoice({
  imported,
  existingNames,
  choice,
  onChange,
}: ImportClashChoiceProps) {
  // Replacing a bucket-synced collection unbinds it (deleteCollectionWithCleanup): say so.
  const clashIsBucketSynced = useCollectionNameIsBucketSynced(imported.name);
  const collections = useCollectionStore((s) => s.collections);
  const updatable = useMemo(
    () => updatableCollections(collections, imported),
    [collections, imported]
  );
  const isNameTaken = existingNames.includes(imported.name);
  if (!isNameTaken && updatable.length === 0) return null;

  const target = updatable.find(({ id }) => id === updateTarget(choice));
  const option = (value: NameClashChoice, label: ReactNode) => (
    <label key={value} className="mt-1 flex items-center gap-2 text-sp-text">
      <input
        type="radio"
        name="import-name-clash"
        checked={choice === value}
        onChange={() => onChange(value)}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <fieldset className="mt-2 text-sp-12">
      <legend className={cn(isNameTaken ? 'text-warning' : 'text-sp-text')}>
        {isNameTaken
          ? `A collection named "${imported.name}" already exists`
          : 'You imported this spec before'}
      </legend>
      {updatable.map(({ id, name }) => option(`update:${id}`, `Update "${name}", keep your edits`))}
      {option(
        'keep-both',
        isNameTaken
          ? `Keep both (import as "${uniqueName(imported.name, [...existingNames])}")`
          : 'Import as a new collection'
      )}
      {isNameTaken &&
        option('replace', 'Replace the existing collection (its linked workflows are removed)')}
      {clashIsBucketSynced && (
        <p className="mt-1 text-sp-muted">
          The existing collection is synced to a bucket: replacing it disconnects it and removes its
          stored bucket credentials on this device. The bucket is not changed.
        </p>
      )}
      {target && <UpdateSummary target={target} imported={imported} />}
    </fieldset>
  );
}

function describeUpdate({ added, changed, isCurrent }: OpenApiUpdate): string {
  if (isCurrent) return 'Nothing to change';
  const parts = [
    ...(added > 0 ? [`adds ${plural(added, 'request')}`] : []),
    ...(changed > 0 ? [`changes ${plural(changed, 'request')}`] : []),
  ];
  return parts.length > 0 ? `This ${parts.join(' and ')}` : 'No request changes';
}

function UpdateSummary({ target, imported }: { target: Collection; imported: Collection }) {
  const update = useMemo(() => updateFromOpenApi(target, imported), [target, imported]);
  return (
    <div className="mt-2 text-sp-text" role="status">
      <p>{describeUpdate(update)}</p>
      {!readOpenApiImport(target) && (
        <p className="mt-1 text-sp-muted">
          Restura has no copy of the spec this collection came from, so your requests stay as they
          are, and it can't tell which ones the spec dropped.
        </p>
      )}
      {update.notes.length > 0 && (
        <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto pr-1 [overflow-wrap:anywhere]">
          {occurrenceKeys(update.notes, String).map(([key, text]) => (
            <li key={key}>{text}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
