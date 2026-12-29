import { bytesToBase64 } from '../../protocol/base64';
import { hasVariableToken } from '../../variables/tokens';
import type { HttpFileBodyPart, HttpFileDocument, HttpFileIssue, HttpFileRequest } from './types';

/** The largest file a body can name. */
export const MAX_HTTP_FILE_BODY_BYTES = 20 * 1024 * 1024;

/**
 * Reads the files the bodies name. `readFile` decides which paths are allowed and throws
 * the reason otherwise, which blocks the request. The app's importer skips this step.
 */
export async function readFileBodies(
  doc: HttpFileDocument,
  readFile: (path: string) => Promise<Uint8Array>
): Promise<HttpFileDocument> {
  const requests: HttpFileRequest[] = [];
  for (const request of doc.requests) {
    const issues: HttpFileIssue[] = [];
    const body: HttpFileBodyPart[] = [];
    for (const part of request.body) {
      if ('text' in part) {
        body.push(part);
        continue;
      }
      try {
        // Files are read before the variables are known.
        if (hasVariableToken(part.path)) throw new Error("a file path can't hold a variable");
        body.push({ ...part, content: bytesToBase64(await readFile(part.path)) });
      } catch (error) {
        body.push(part);
        issues.push({
          effect: 'blocks',
          kind: 'body-file',
          line: part.line,
          message: `${part.path}: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    requests.push({ ...request, body, issues: [...request.issues, ...issues] });
  }
  return { ...doc, requests };
}
