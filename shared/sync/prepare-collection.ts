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
import {
  countCollectionInlineSecrets,
  redactCollectionSecrets,
} from '../secrets/collection-redaction';
import type { Collection } from '../types';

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
  const redacted = redactCollectionSecrets(collection);
  const oc = internalToOC(redacted);
  return {
    collection: redacted,
    files: collectionToLayoutFiles(oc),
    bundled: collectionToBundledYAML(oc),
    redactedCount,
  };
}
