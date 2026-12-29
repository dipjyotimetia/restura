import { basename } from 'node:path';
import {
  type HttpFileFolder,
  httpFileFolder,
  readHttpFileBody,
} from '../../../../cli/src/runner/httpFileDisk';
import {
  type HttpFileCollection,
  type HttpFileDocument,
  type HttpFileIssue,
  type HttpFilePlan,
  httpFileToCollection,
  parseHttpFile,
  readFileBodies,
} from '../../../../shared/collections/http-file';

export const isHttpFile = (path: string): boolean => /\.(http|rest)$/i.test(path);

export interface HttpDocument extends HttpFileCollection {
  doc: HttpFileDocument;
}

/** One whose requests can be sent. */
export interface OpenHttpDocument extends HttpDocument {
  folder: HttpFileFolder;
}

/** The text alone; files that bodies name are not read. */
export function readHttpDocument(path: string, text: string): HttpDocument {
  const doc = parseHttpFile(text);
  return { doc, ...httpFileToCollection(doc, { name: basename(path) }) };
}

/** With the files that bodies name, from inside `workspace`. */
export async function openHttpDocument(
  path: string,
  text: string,
  workspace: string
): Promise<OpenHttpDocument> {
  const folder = await httpFileFolder(path, workspace);
  const doc = await readFileBodies(parseHttpFile(text), (file) => readHttpFileBody(file, folder));
  return { folder, doc, ...httpFileToCollection(doc, { name: basename(path) }) };
}

export const planAtLine = (
  { plans }: Pick<HttpFileCollection, 'plans'>,
  line: number
): HttpFilePlan | undefined => plans.find(({ lines }) => lines.start <= line && line <= lines.end);

export function httpDocumentIssues(path: string, text: string): HttpFileIssue[] {
  const { doc, plans } = readHttpDocument(path, text);
  const seen = new Set<string>();
  // Several requests can share a variable, and with it its problem.
  return [...doc.issues, ...plans.flatMap((plan) => plan.issues)].filter((issue) => {
    const key = `${issue.line}:${issue.message}`;
    return !seen.has(key) && seen.add(key);
  });
}
