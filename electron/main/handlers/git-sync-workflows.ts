import { loadOwsWorkflowArtifact, owsArtifactRelativePaths } from '@shared/ows/node/workspace';
import { GitError } from './git-runtime';

/**
 * Whether a changed file is one of the three files of a workflow Restura keeps
 * next to the collection. They name saved requests and hold no endpoint, header
 * or credential, which reading the workflow with its schemas checks. A file that
 * is gone counts too: the workflow was deleted.
 */
export async function isWorkflowFile(
  directory: string,
  file: string,
  present: boolean
): Promise<boolean> {
  const id = /^workflows\/([^/]+)\/[^/]+$/.exec(file)?.[1];
  if (!id) return false;
  try {
    if (!owsArtifactRelativePaths(id).includes(file)) return false;
  } catch {
    return false; // not a name Restura gives a workflow
  }
  if (!present) return true;
  try {
    await loadOwsWorkflowArtifact(directory, id);
    return true;
  } catch (error) {
    throw new GitError(
      `Sync blocked: ${file} is not a valid workflow file (${error instanceof Error ? error.message : String(error)}). Fix or remove it, then sync again.`,
      'invalid-collection-file'
    );
  }
}
