/**
 * The single always-redact entry point for collection sync and sharing
 * (ADR 0047). Every channel — folder sync, git Sync, share links, bucket
 * sync — calls this and only uploads/encrypts what it returns. It never
 * consults the export dialog's optional "include secrets" toggle: inline
 * secrets are always blanked, SecretRef handles survive as handles.
 *
 * Environments are not part of a Collection and are not synced in v1.
 */

import { internalToOC } from '../opencollection/from-internal';
import { collectionToBundledYAML, collectionToLayoutFiles } from '../opencollection/layout';
import type { OpenCollection } from '../opencollection/schemas';
import {
  countCollectionInlineSecrets,
  redactCollectionSecrets,
} from '../secrets/collection-redaction';
import type { Collection, CollectionItem } from '../types';

export interface PreparedCollection {
  /** The redacted collection (input is not mutated). */
  collection: Collection;
  /** OpenCollection directory layout: relative POSIX path → YAML text. */
  files: Record<string, string>;
  /** Bundled single-file OpenCollection YAML (`bundled: true`). */
  bundled: string;
  /** Inline secrets blanked; surface it so the user knows what did not travel. */
  redactedCount: number;
}

export function prepareCollectionForSync(collection: Collection): PreparedCollection {
  const redactedCount = countCollectionInlineSecrets(collection);
  const redacted = withoutPrivateVariables(redactCollectionSecrets(collection));
  const oc = stripEnvironments(internalToOC(redacted));
  const bag = (redacted as { _oc?: OpenCollection })._oc;
  return {
    collection: bag ? ({ ...redacted, _oc: stripEnvironments(bag) } as Collection) : redacted,
    files: collectionToLayoutFiles(oc),
    bundled: collectionToBundledYAML(oc),
    redactedCount,
  };
}

/**
 * ADR 0047 invariant 2: environments never sync. The OpenCollection root keeps
 * collection variables in `config.environments[0].variables`; anything else
 * under `config.environments` (extra environments carried by the `_oc`
 * passthrough of an imported collection) is dropped here.
 */
function stripEnvironments(oc: OpenCollection): OpenCollection {
  const environments = oc.config?.environments;
  if (!oc.config || environments === undefined) return oc;
  const first = environments[0];
  const config = { ...oc.config };
  if (first?.variables && first.variables.length > 0) {
    config.environments = [{ name: first.name, variables: first.variables }];
  } else {
    delete config.environments;
  }
  const next = { ...oc };
  if (Object.keys(config).length > 0) next.config = config;
  else delete next.config;
  return next;
}

/**
 * Private variables are per-machine (`variablesFromInternal` never exports
 * them); drop them from the returned collection too so no channel can upload
 * one by serialising `PreparedCollection.collection` directly.
 */
export function withoutPrivateVariables(collection: Collection): Collection {
  const stripItems = (items: CollectionItem[]): CollectionItem[] =>
    items.map((item) => {
      const next: CollectionItem = { ...item };
      if (next.variables) next.variables = next.variables.filter((v) => !v.private);
      if (next.items) next.items = stripItems(next.items);
      return next;
    });
  const out: Collection = { ...collection, items: stripItems(collection.items) };
  if (collection.variables) out.variables = collection.variables.filter((v) => !v.private);
  return out;
}
