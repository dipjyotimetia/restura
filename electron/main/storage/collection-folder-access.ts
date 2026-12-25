/** Why Restura cannot use a collection's folder, in words that say what to do. */

import * as fsp from 'node:fs/promises';
import { getAllowedRootForPath, isPathRealSafe } from './file-operations';

export interface FolderProblem {
  error: string;
  /** The folder is not there, so the user has to say where it is now. */
  missing?: true;
}

const NOT_ALLOWED =
  'Access denied: Path is outside allowed directories. Choose the folder with Browse: ' +
  'Restura opens a folder outside your home folder only when you pick it there.';

function isGone(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export async function folderProblem(
  directoryPath: string,
  { mayCreate = false, hadFiles = false } = {}
): Promise<FolderProblem | undefined> {
  // Only for a folder it may use does the answer depend on whether it exists.
  if (!getAllowedRootForPath(directoryPath)) return { error: NOT_ALLOWED };
  const gone = await fsp.stat(directoryPath).then(() => false, isGone);
  if (gone && !mayCreate) {
    return {
      missing: true,
      error: `The folder ${directoryPath} is missing. It was moved, renamed or deleted, or its drive is not connected.`,
    };
  }
  if (!(await isPathRealSafe(directoryPath))) return { error: NOT_ALLOWED };
  // What is left where a drive or a share was connected. Files put there would be
  // hidden as soon as it is back.
  const isEmpty = hadFiles && (await fsp.readdir(directoryPath)).length === 0;
  if (!isEmpty) return undefined;
  return {
    missing: true,
    error: `The folder ${directoryPath} is empty now. Its files were moved or deleted, or its drive is not connected.`,
  };
}

const WRITE_ERRORS: Record<string, string> = {
  EROFS: 'the folder is read-only',
  EACCES: 'you have no permission to write to the folder',
  EPERM: 'you have no permission to write to the folder',
  ENOSPC: 'the disk is full',
  EDQUOT: 'your disk quota is used up',
  EIO: 'the drive reported an error',
  EBUSY: 'another program is using a file in the folder',
};

export function saveErrorText(error: unknown): string {
  const reason = WRITE_ERRORS[(error as NodeJS.ErrnoException)?.code ?? ''];
  return reason ? `Nothing was saved: ${reason}.` : String(error);
}
