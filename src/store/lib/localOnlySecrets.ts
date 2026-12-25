import { isRecord } from '@shared/object-keys';
import type { ItemFiles } from '@shared/opencollection/item-files';
import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import type { Collection, CollectionItem } from '@/types';
import { withoutPrivateVariables } from './localVariables';

/**
 * File collections (ADR 0047 / ADR-0007): a save never writes a secret value to
 * the folder, so a reload or a merge would blank one that only this window
 * holds (an unsaved bearer token, a secret variable). There is no safe way to
 * put it back: a remote change to a token URL, a `{{baseUrl}}` variable,
 * inherited auth, a script or a header can redirect where it is sent. While such
 * a value exists the user chooses keep local / load external (fail closed).
 *
 * A folder can also have a literal secret in a file somebody else wrote. The
 * window then holds what the file says, and a reload loses nothing.
 */

type Secrets = Map<string, string[]>;

/** Every place where `redacted` has another value than `node`, with that value. */
function removedValues(node: unknown, redacted: unknown, path: string, found: string[]): string[] {
  if (Array.isArray(node) && Array.isArray(redacted) && node.length === redacted.length) {
    for (const [index, value] of node.entries()) {
      removedValues(value, redacted[index], `${path}/${index}`, found);
    }
  } else if (isRecord(node) && isRecord(redacted)) {
    for (const [key, value] of Object.entries(node)) {
      removedValues(value, redacted[key], `${path}/${key}`, found);
    }
  } else if (node !== redacted) {
    found.push(`${path}=${JSON.stringify(node)}`);
  }
  return found;
}

/** The secrets of each item, and of the collection itself under ''. */
function secretsOf(collection: Collection): Map<CollectionItem | undefined, string[]> {
  const { items, ...root } = withoutPrivateVariables(collection);
  const { items: redactedItems, ...redactedRoot } = redactCollectionSecrets({ ...root, items });
  const found = new Map<CollectionItem | undefined, string[]>();
  found.set(undefined, removedValues(root, redactedRoot, '', []));
  const walk = (
    own: readonly CollectionItem[],
    level: readonly CollectionItem[],
    redacted: readonly CollectionItem[]
  ) => {
    for (const [index, { items: children = [], ...item }] of level.entries()) {
      const { items: redactedChildren = [], ...rest } = redacted[index] as CollectionItem;
      found.set(own[index], removedValues(item, rest, '', []));
      walk(own[index]?.items ?? [], children, redactedChildren);
    }
  };
  walk(collection.items, items, redactedItems);
  return found;
}

/** Per collection, the secrets that are in its files, by item id. */
const inFiles = new Map<string, Secrets>();

/**
 * Read them from a collection just loaded, before it is brought in line with the
 * open one. Call the result once its items have their final ids.
 */
export function readSecretsOnDisk(loaded: Collection): () => void {
  const found = secretsOf(loaded);
  return () => {
    const byId: Secrets = new Map();
    for (const [item, secrets] of found) if (secrets.length) byId.set(item?.id ?? '', secrets);
    inFiles.set(loaded.id, byId);
  };
}

/** After a save: a file that was written again has no secret in it any more. */
export function noteRewrittenFiles(
  collectionId: string,
  itemFiles: ItemFiles,
  rewritten: readonly string[]
): void {
  const secrets = inFiles.get(collectionId);
  if (!secrets) return;
  const written = new Set(rewritten);
  const isRootWritten = rewritten.some((file) => /^opencollection\.ya?ml$/.test(file));
  for (const id of secrets.keys()) {
    const file = itemFiles[id];
    // An SSE, MCP or broker item is in the root document.
    if (file === undefined ? isRootWritten : written.has(file)) secrets.delete(id);
  }
}

export function forgetSecretsOnDisk(collectionId: string): void {
  inFiles.delete(collectionId);
}

/** Whether a reload or a merge from the redacted form would blank anything at all. */
export function holdsSecrets(local: Collection): boolean {
  return [...secretsOf(local).values()].some((secrets) => secrets.length > 0);
}

/** True when a reload would lose a secret that no file has. */
export function hasLocalOnlySecrets(local: Collection): boolean {
  const known = inFiles.get(local.id);
  return [...secretsOf(local)].some(([item, secrets]) => {
    const onDisk = new Set(known?.get(item?.id ?? ''));
    return secrets.some((secret) => !onDisk.has(secret));
  });
}
