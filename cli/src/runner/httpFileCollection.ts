import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  type HttpFileIssue,
  type HttpFilePlan,
  httpFileToCollection,
  parseHttpFile,
  readFileBodies,
} from '@shared/collections/http-file';
import type { Collection } from '@shared/types';
import { type HttpFileFolder, httpFileFolder, readHttpFileBody } from './httpFileDisk.js';

export const isHttpFile = (path: string): boolean => /\.(http|rest)$/i.test(path);

/** What a run needs from the file besides its collection. */
export interface LoadedHttpFile {
  folder: HttpFileFolder;
  plans: HttpFilePlan[];
  /** Not tied to one request. */
  issues: HttpFileIssue[];
}

export async function loadHttpFile(
  path: string
): Promise<{ collection: Collection; httpFile: LoadedHttpFile }> {
  const name = basename(path);
  const parsed = parseHttpFile(await readFile(path, 'utf-8'));
  if (parsed.requests.length === 0) {
    const reason = parsed.issues.find(({ effect }) => effect === 'blocks');
    throw new Error(`No requests found in ${name}${reason ? `: ${reason.message}` : ''}`);
  }
  const folder = await httpFileFolder(path, process.cwd());
  const doc = await readFileBodies(parsed, (file) => readHttpFileBody(file, folder));
  const { collection, plans } = httpFileToCollection(doc, { name });
  return { collection, httpFile: { folder, plans, issues: doc.issues } };
}
