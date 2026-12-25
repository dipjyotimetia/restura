/** The user's answers to the conflicts of a bucket sync, applied to the merged files. */
import { layoutFilesToCollection } from './engine-layout';
import {
  type SyncFileConflict,
  SyncIntegrityError,
  type SyncResolution,
  type SyncResolutions,
} from './engine-types';
import { prepareCollectionForSync } from './prepare-collection';

/** Every conflict needs an answer bound to the remote hash it still has; else none apply. */
function applicableResolutions(
  conflicts: SyncFileConflict[],
  resolutions: SyncResolutions | undefined
): Map<string, string | null> | null {
  if (!resolutions) return null;
  const out = new Map<string, string | null>();
  for (const conflict of conflicts) {
    const answer: SyncResolution | undefined = Object.hasOwn(resolutions, conflict.path)
      ? resolutions[conflict.path]
      : undefined;
    if (
      !answer ||
      answer.remoteSha256 !== conflict.remoteSha256 ||
      answer.localSha256 !== conflict.localSha256
    ) {
      return null;
    }
    out.set(conflict.path, answer.content);
  }
  return out;
}

/**
 * `merged` with every conflict answered, or null while an answer is missing or
 * was given to another version of the file.
 *
 * Hand-edited answers bypassed prepareCollectionForSync: they go through it here
 * (parse, always-on redaction, layout), so a secret typed into the merge editor
 * never reaches the bucket or the base.
 */
export function applyAnswers(
  merged: ReadonlyMap<string, string>,
  conflicts: SyncFileConflict[],
  resolutions: SyncResolutions | undefined,
  collectionId: string
): Map<string, string> | null {
  const answers = applicableResolutions(conflicts, resolutions);
  if (!answers) return null;
  const out = new Map(merged);
  const edited: string[] = [];
  for (const [path, content] of answers) {
    if (content === null) out.delete(path);
    else {
      out.set(path, content);
      edited.push(path);
    }
  }
  if (edited.length === 0) return out;
  let clean: Record<string, string>;
  try {
    clean = prepareCollectionForSync(
      layoutFilesToCollection(Object.fromEntries(out), collectionId)
    ).files;
  } catch (error) {
    // An answer the layout reader accepts but the collection parser cannot read
    // (e.g. a mapping with no `info`) throws a raw TypeError deep in the parser.
    if (error instanceof SyncIntegrityError) throw error;
    throw notACollectionFile(edited.join(', '));
  }
  const moved = edited.filter((path) => clean[path] === undefined);
  if (moved.length > 0) {
    // An answer can change a name, and with it the file name: every file is still there.
    if (Object.keys(clean).length === out.size) return new Map(Object.entries(clean));
    throw notACollectionFile(moved.join(', '));
  }
  for (const path of edited) out.set(path, clean[path] as string);
  return out;
}

function notACollectionFile(paths: string): SyncIntegrityError {
  return new SyncIntegrityError(
    `The resolved content for ${paths} is not a valid collection file.`,
    'resolution'
  );
}
