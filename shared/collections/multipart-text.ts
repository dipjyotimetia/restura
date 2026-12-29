import { v4 as uuid } from 'uuid';
import { bytesToBase64 } from '../protocol/base64';
import type { FormDataItem } from '../types';

/**
 * Reads a `multipart/form-data` body written as text: Chrome's HAR export lists no
 * `params` for one, and a `.http` file spells the whole body out.
 */

export interface MultipartTextPart {
  name: string;
  /** Set for a file part, also when it is empty (no file was chosen). */
  fileName?: string;
  contentType?: string;
  content: string;
}

/** The parts, or undefined when `text` is not a multipart/form-data body. */
export function parseMultipartText(text: string): MultipartTextPart[] | undefined {
  const delimiter = text.trimStart().split(/\r?\n/, 1)[0]?.trimEnd() ?? '';
  if (!/^--./.test(delimiter)) return undefined;
  // A delimiter counts only on a line of its own.
  const line = new RegExp(
    `(?:^|\\r?\\n)${delimiter.replace(/[^\w-]/g, '\\$&')}(--)?[ \\t]*(?=\\r?\\n|$)`
  );
  const [, ...chunks] = text.trimStart().split(line);
  const parts: MultipartTextPart[] = [];
  // Splitting on one group gives [closing marker, chunk, closing marker, chunk, ...].
  for (let i = 0; i < chunks.length && chunks[i] === undefined; i += 2) {
    const part = parsePart(chunks[i + 1] ?? '');
    if (!part) return undefined;
    parts.push(part);
  }
  return parts;
}

function parsePart(chunk: string): MultipartTextPart | undefined {
  const [, head = '', body = ''] =
    /^\r?\n((?:[^\r\n]+(?:\r?\n|$))*)(?:\r?\n([\s\S]*))?$/.exec(chunk) ?? [];
  const headers = new Map(
    head.split(/\r?\n/).map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()] as const;
    })
  );
  const disposition = headers.get('content-disposition') ?? '';
  const name = parameter(disposition, 'name');
  if (name === undefined) return undefined;
  const fileName = parameter(disposition, 'filename');
  const contentType = headers.get('content-type');
  return {
    name,
    ...(fileName !== undefined ? { fileName } : {}),
    ...(contentType ? { contentType } : {}),
    content: body,
  };
}

/** Browsers write `"`, CR and LF in a name as `%22`, `%0D` and `%0A`. */
function parameter(disposition: string, key: string): string | undefined {
  // One parameter after the other: a quoted value can hold `; name=`.
  const all = disposition.matchAll(/;\s*([^\s=;"]+)\s*=\s*(?:"([^"]*)"|([^;"]*))/g);
  const [, , quoted, bare] = [...all].find((match) => match[1]?.toLowerCase() === key) ?? [];
  if (bare !== undefined) return bare.trim();
  return quoted?.replace(/%22/g, '"').replace(/%0D/gi, '\r').replace(/%0A/gi, '\n');
}

/**
 * The parts as form rows, a file's text packed as its bytes. `onLostFile` is told
 * of each named file whose contents are not in the text: left out, or damaged
 * because they were no text.
 */
export function multipartFormRows(
  parts: readonly MultipartTextPart[],
  onLostFile: (fileName: string) => void
): FormDataItem[] {
  return parts.map(({ name, fileName, contentType, content }) => {
    const base = {
      id: uuid(),
      key: name,
      enabled: true,
      ...(contentType ? { contentType } : {}),
    };
    if (fileName === undefined) return { ...base, value: content, type: 'text' };
    const captured = content !== '' && !content.includes('\uFFFD');
    if (!captured && fileName) onLostFile(fileName);
    const value = captured ? bytesToBase64(new TextEncoder().encode(content)) : '';
    return { ...base, value, type: 'file', fileName };
  });
}
