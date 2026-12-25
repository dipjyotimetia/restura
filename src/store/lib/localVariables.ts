/**
 * What this computer keeps about a folder collection's variables. The files do
 * not hold a "Keep local" variable, nor the value of a secret one.
 */
import { isReferenceOnly } from '@shared/secrets/reference-only';
import type { Collection, CollectionItem, ScopedVariable } from '@/types';

type Scope = Pick<Collection, 'variables'>;

function withoutPrivate<T extends Scope>(scope: T): T {
  if (!scope.variables?.some((variable) => variable.private)) return scope;
  return { ...scope, variables: scope.variables.filter((variable) => !variable.private) };
}

/** The collection as its files can hold it: a "Keep local" variable is never at stake. */
export function withoutPrivateVariables(collection: Collection): Collection {
  const strip = (items: readonly CollectionItem[]): CollectionItem[] =>
    items.map((item) => withoutPrivate(item.items ? { ...item, items: strip(item.items) } : item));
  return { ...withoutPrivate(collection), items: strip(collection.items) };
}

/** A secret variable is only a name on disk: its keychain or `{{variable}}` reference is here. */
function keepReference(onDisk: ScopedVariable, open: ScopedVariable | undefined): ScopedVariable {
  if (!open?.secret || !onDisk.secret || onDisk.value) return onDisk;
  const { secretRef, value } = open;
  const isPointer = typeof secretRef === 'object' && secretRef.kind !== 'inline';
  if (isPointer) return { ...onDisk, secretRef };
  return isReferenceOnly(value) ? { ...onDisk, value } : onDisk;
}

function keepIn(open: Scope, fromDisk: Scope): void {
  const before = open.variables ?? [];
  if (before.length === 0) return;
  const variables = (fromDisk.variables ?? []).map((variable) =>
    keepReference(
      variable,
      before.find((candidate) => !candidate.private && candidate.key === variable.key)
    )
  );
  for (const [index, variable] of before.entries()) {
    if (variable.private) variables.splice(index, 0, variable);
  }
  if (variables.length > 0) fromDisk.variables = variables;
}

/** Put them back into a version that was just read from disk, whose items have their ids. */
export function keepLocalVariables(open: Collection, fromDisk: Collection): void {
  const folders = new Map<string, CollectionItem>();
  const collect = (items: readonly CollectionItem[]): void => {
    for (const item of items) {
      if (item.items) {
        folders.set(item.id, item);
        collect(item.items);
      }
    }
  };
  collect(open.items);
  const keep = (items: readonly CollectionItem[]): void => {
    for (const item of items) {
      const before = folders.get(item.id);
      if (before && before !== item) keepIn(before, item);
      if (item.items) keep(item.items);
    }
  };
  keepIn(open, fromDisk);
  keep(fromDisk.items);
}
