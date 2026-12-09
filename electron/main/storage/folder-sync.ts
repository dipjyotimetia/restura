/**
 * Folder sync merge engine (ADR 0047, phase 1). Pure over file contents: the
 * collection manager supplies the base snapshot, the local file and the
 * incoming file (a provider conflict copy or an external edit) and writes what
 * this returns. Every written result goes through `redactOcBag`, the same OC
 * redaction the directory save path applies, so a merge can never put a
 * credential on disk that the save path would have blanked.
 */

import {
  detectOpenCollectionMergeFile,
  type OpenCollectionMergeFileKind,
  parseOpenCollectionMergeFile,
  serializeOpenCollectionMergeFile,
} from '@shared/opencollection/merge-file';
import { redactOcBag } from '@shared/secrets/collection-redaction';
import { createStructuredMerge, type StructuredMerge } from '@shared/sync/structured-merge';

export type SyncedFileMerge =
  | { status: 'clean'; content: string | null }
  | {
      status: 'conflict';
      kind: OpenCollectionMergeFileKind;
      structured: StructuredMerge;
      proposedContent: string;
    }
  | { status: 'unsupported'; reason: string };

/** Parsed OpenCollection document, or undefined when the file is not one. */
export function parseSyncDocument(relativePath: string, raw: string): unknown {
  const kind = detectOpenCollectionMergeFile(relativePath, [raw]);
  if (!kind) return undefined;
  try {
    return parseOpenCollectionMergeFile(relativePath, raw, kind);
  } catch {
    return undefined;
  }
}

function serializeRedacted(document: unknown): string {
  return serializeOpenCollectionMergeFile(redactOcBag(document));
}

export function mergeSyncedFile(input: {
  path: string;
  /** Parsed last-synced content, undefined when no snapshot exists. */
  base: unknown;
  local: string | null;
  incoming: string | null;
}): SyncedFileMerge {
  const { path, base, local, incoming } = input;
  if (local === incoming) return { status: 'clean', content: local };
  const present = [local, incoming].filter((side): side is string => side !== null);
  const kind = detectOpenCollectionMergeFile(path, present);
  if (!kind) return { status: 'unsupported', reason: `${path} is not an OpenCollection file` };
  let localDoc: unknown;
  let incomingDoc: unknown;
  try {
    localDoc = local === null ? undefined : parseOpenCollectionMergeFile(path, local, kind);
    incomingDoc =
      incoming === null ? undefined : parseOpenCollectionMergeFile(path, incoming, kind);
  } catch (error) {
    return {
      status: 'unsupported',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  const structured = createStructuredMerge(base, localDoc, incomingDoc);
  if (structured.conflicts.length === 0) {
    return {
      status: 'clean',
      content: structured.result === undefined ? null : serializeRedacted(structured.result),
    };
  }
  return {
    status: 'conflict',
    kind,
    structured,
    proposedContent: serializeOpenCollectionMergeFile(structured.result ?? {}),
  };
}

/** Validate user-resolved content and redact it for writing. Throws on invalid content. */
export function resolveSyncedContent(
  relativePath: string,
  kind: OpenCollectionMergeFileKind,
  content: string
): string {
  return serializeRedacted(parseOpenCollectionMergeFile(relativePath, content, kind));
}
