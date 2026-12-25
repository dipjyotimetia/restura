import { v4 as uuid } from 'uuid';
import type {
  AuthConfig,
  BodyType,
  Collection,
  CollectionItem,
  HttpRequest,
  KeyValue,
} from '@/types';
import { multipartFormRows, parseMultipartText } from './multipartText';
import { coerceHttpMethod, type ImportResult, type ImportWarning } from './types';

/**
 * VS Code REST Client and JetBrains HTTP Client share the same base `.http`
 * grammar (`###` separators, `@name`, file-level `@var = value`, `{{var}}`).
 * JetBrains layers `< {% %}` / `> {% %}` script blocks on top — detecting
 * those only changes whether the script scanner runs; everything else is
 * parsed identically for both tools.
 */
export interface ImportHttpFileOptions {
  /** Source filename, used only to derive the collection/environment name. */
  fileName?: string;
}

const NAME_ANNOTATION = /^(?:\/\/|#)\s*@name\s+(.+)$/;
const FILE_VAR = /^@([A-Za-z_][\w-]*)\s*=\s*(.*)$/;
const REQUEST_LINE = /^([A-Za-z]+)\s+(\S+)(?:\s+HTTP\/\d(?:\.\d)?)?\s*$/;
/** A request line with no method means GET. It must look like an address, not a word. */
const BARE_URL_LINE =
  /^((?:https?:\/\/|\/|\{\{|[\w-]+(?:\.[\w-]+)*[.:/])\S*)(?:\s+HTTP\/\d(?:\.\d)?)?\s*$/i;
/** `< ./body.json` / `<@utf8 ./body.json`: a body read from a local file. */
const BODY_FILE_LINE = /^<(?:@[\w-]*)?\s+(\S.*)$/;
/** JetBrains' saved-response links: `<> ./response.json`, `>> ./my out.json`, `>>! out`. */
const RESPONSE_LINK = /^(?:<>|>>!?)\s+(\S.*)$/;
/** A target that can only be a file: it starts like a path, or is one word with an extension. */
const FILE_TARGET = /^(?:[./~\\]|[a-z]:[\\/]|\{\{)|^\S+\.\w+$/i;
const HEADER_LINE = /^([^:\s][^:]*):\s?(.*)$/;
const SCRIPT_OPEN = /^([<>])\s*\{%\s*(.*)$/;
const DYNAMIC_VAR = /\{\{\$([A-Za-z0-9_]+)(?:\([^)]*\))?\}\}/g;

export function importHttpFile(source: string, options: ImportHttpFileOptions = {}): ImportResult {
  const warnings: ImportWarning[] = [];
  const lines = source.split(/\r\n|\n/);

  const blockStarts: number[] = [];
  lines.forEach((line, i) => {
    if (/^###/.test(line)) blockStarts.push(i);
  });

  const prefixEnd = blockStarts[0] ?? lines.length;
  const filePrefixLines = lines.slice(0, prefixEnd);
  const fileVariables = parseFileVariables(filePrefixLines);

  // A request that precedes the first `###` (or a file with no `###` at all)
  // is an implicit first block. Include directly-preceding comment lines so
  // `# @name foo` annotations are kept.
  const implicitStart = findImplicitBlockStart(filePrefixLines);

  const dynamicVarCounts = new Map<string, number>();
  const items: CollectionItem[] = [];

  const offset = implicitStart === -1 ? 0 : 1;
  if (implicitStart !== -1) {
    const blockLines = ['###', ...lines.slice(implicitStart, prefixEnd)];
    const item = parseBlock(blockLines, 1, warnings, dynamicVarCounts, fileVariables);
    if (item) items.push(item);
  }

  blockStarts.forEach((startIdx, i) => {
    const endIdx = blockStarts[i + 1] ?? lines.length;
    const blockLines = lines.slice(startIdx, endIdx);
    const item = parseBlock(blockLines, i + 1 + offset, warnings, dynamicVarCounts, fileVariables);
    if (item) items.push(item);
  });

  for (const [varName, count] of dynamicVarCounts) {
    warnings.push({ kind: 'unknown-dynamic-var', varName, count });
  }

  const collectionName = options.fileName
    ? options.fileName.replace(/\.(http|rest)$/i, '')
    : 'HTTP File Import';

  const collection: Collection = { id: uuid(), name: collectionName, items };
  const result: ImportResult = { collection, warnings };

  if (fileVariables.length > 0) {
    result.environments = [
      {
        id: uuid(),
        name: options.fileName ? `${collectionName} variables` : 'HTTP File Variables',
        variables: fileVariables,
      },
    ];
  }

  return result;
}

function findImplicitBlockStart(prefix: string[]): number {
  const reqIdx = prefix.findIndex((raw) => {
    const t = raw.trim();
    if (t === '' || t.startsWith('#') || t.startsWith('//') || FILE_VAR.test(t)) return false;
    return parseRequestLine(t) !== undefined;
  });
  if (reqIdx === -1) return -1;
  let start = reqIdx;
  while (start > 0) {
    const t = (prefix[start - 1] ?? '').trim();
    if (t.startsWith('#') || t.startsWith('//')) start--;
    else break;
  }
  return start;
}

function parseRequestLine(line: string): { method: string; url: string } | undefined {
  const [, method, url] = REQUEST_LINE.exec(line) ?? [];
  // `example.test/x HTTP/1.1` also reads as a method and a URL, except for the punctuation.
  if (method && url && !/^HTTP\/\d/.test(url)) return { method, url };
  const bare = BARE_URL_LINE.exec(line)?.[1];
  return bare ? { method: 'GET', url: bare } : undefined;
}

function parseFileVariables(lines: string[]): KeyValue[] {
  const vars: KeyValue[] = [];
  for (const raw of lines) {
    const match = FILE_VAR.exec(raw.trim());
    if (match) {
      vars.push({ id: uuid(), key: match[1]!, value: match[2] ?? '', enabled: true });
    }
  }
  return vars;
}

function parseBlock(
  blockLines: string[],
  index: number,
  warnings: ImportWarning[],
  dynamicVarCounts: Map<string, number>,
  fileVariables: KeyValue[]
): CollectionItem | null {
  const headerMatch = /^###\s?(.*)$/.exec(blockLines[0] ?? '');
  const headerName = headerMatch?.[1]?.trim() || undefined;

  let cursor = 1;
  let explicitName: string | undefined;
  let preRequestScript: string | undefined;

  while (cursor < blockLines.length) {
    const line = blockLines[cursor]!;
    const trimmed = line.trim();
    if (trimmed === '') {
      cursor++;
      continue;
    }
    const nameMatch = NAME_ANNOTATION.exec(trimmed);
    if (nameMatch) {
      explicitName = nameMatch[1]!.trim();
      cursor++;
      continue;
    }
    const scriptOpen = SCRIPT_OPEN.exec(trimmed);
    if (scriptOpen && scriptOpen[1] === '<') {
      const block = collectScriptBlock(blockLines, cursor);
      preRequestScript = block.content;
      cursor = block.nextIndex;
      continue;
    }
    // `@name = value` inside a block's prelude is still a file variable
    // (REST Client / JetBrains allow it anywhere); collect it into the same
    // environment as the top-level ones rather than treating it as the
    // request line.
    const varMatch = FILE_VAR.exec(trimmed);
    if (varMatch?.[1]) {
      fileVariables.push({
        id: uuid(),
        key: varMatch[1],
        value: varMatch[2] ?? '',
        enabled: true,
      });
      cursor++;
      continue;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('#')) {
      cursor++;
      continue;
    }
    break;
  }

  const requestName = explicitName ?? headerName ?? `Request ${index}`;
  const requestLineRaw = blockLines[cursor];
  if (requestLineRaw === undefined) return null;
  const requestLine = parseRequestLine(requestLineRaw.trim());
  if (!requestLine) {
    warnings.push({
      kind: 'unmodelled-construct',
      construct: 'request-line',
      requestName,
      detail: 'The request line could not be read, so the request was skipped',
    });
    return null;
  }
  cursor++;

  // JetBrains/REST Client continuation: indented lines starting with `?` or `&`
  // extend the request URL.
  let rawUrl = requestLine.url;
  while (cursor < blockLines.length) {
    const line = blockLines[cursor] ?? '';
    if (/^\s+[?&]/.test(line)) {
      rawUrl += line.trim();
      cursor++;
    } else break;
  }

  const method = coerceHttpMethod(requestLine.method, requestName, warnings);
  const { url, params } = splitUrlAndParams(rawUrl);

  const headers: KeyValue[] = [];
  while (cursor < blockLines.length) {
    const line = blockLines[cursor]!;
    if (line.trim() === '') {
      cursor++;
      break;
    }
    const headerMatch2 = HEADER_LINE.exec(line);
    if (!headerMatch2) break;
    headers.push({
      id: uuid(),
      key: headerMatch2[1]!.trim(),
      value: headerMatch2[2]!.trim(),
      enabled: true,
    });
    cursor++;
  }

  let testScript: string | undefined;
  const bodyLines: string[] = [];
  while (cursor < blockLines.length) {
    const line = blockLines[cursor]!;
    const scriptOpen = SCRIPT_OPEN.exec(line.trim());
    if (scriptOpen && scriptOpen[1] === '>') {
      const block = collectScriptBlock(blockLines, cursor);
      testScript = block.content;
      cursor = block.nextIndex;
      continue;
    }
    cursor++;
    const bodyFile = BODY_FILE_LINE.exec(line.trim())?.[1];
    if (bodyFile) warnings.push({ kind: 'unresolved-file', option: requestName, path: bodyFile });
    else bodyLines.push(line);
  }
  const ownLines = withoutResponseLinks(bodyLines);
  const bodyText = ownLines.join('\n').trim();
  // A link can name any file, so one that reads like prose may have been body text.
  const prose = bodyLines
    .slice(ownLines.length)
    .find((line) => !FILE_TARGET.test(RESPONSE_LINK.exec(line.trim())?.[1] ?? './'));
  if (prose !== undefined) {
    warnings.push({
      kind: 'unmodelled-construct',
      construct: 'response link',
      requestName,
      detail: `left out of the body: ${prose.trim()}`,
    });
  }

  const contentTypeHeader = headers.find((h) => h.key.toLowerCase() === 'content-type');
  const body = convertBody(contentTypeHeader?.value, bodyText);
  // The form is built again, under a boundary of its own.
  if (body.type === 'form-data') headers.splice(headers.indexOf(contentTypeHeader as KeyValue), 1);
  const auth = takeAuth(headers);

  trackDynamicVars(rawUrl, dynamicVarCounts);
  for (const h of headers) trackDynamicVars(h.value, dynamicVarCounts);
  trackDynamicVars(bodyText, dynamicVarCounts);

  const request: HttpRequest = {
    id: uuid(),
    name: requestName,
    type: 'http',
    method,
    url,
    headers,
    params,
    body,
    auth,
    ...(preRequestScript ? { preRequestScript } : {}),
    ...(testScript ? { testScript } : {}),
  };

  if (preRequestScript) {
    warnings.push({
      kind: 'unrecognized-script-type',
      scriptType: 'jetbrains-http-client-script',
      requestName,
    });
  }
  if (testScript) {
    warnings.push({
      kind: 'unrecognized-script-type',
      scriptType: 'jetbrains-http-client-script',
      requestName,
    });
  }

  return { id: uuid(), name: requestName, type: 'request', request };
}

/**
 * The body without the response links that follow it, and any comments after those.
 * The same text inside the body is content. A link that has a blank line above it can
 * name any file; one directly under a body line has to look like a file, or a quoted
 * `>> see you there` would be taken for one.
 */
function withoutResponseLinks(lines: readonly string[]): string[] {
  const text = lines.map((line) => line.trim());
  let end = lines.length;
  for (let i = end - 1; i >= 0; i--) {
    const line = text[i] ?? '';
    const target = RESPONSE_LINK.exec(line)?.[1];
    if (target && (!text[i - 1] || FILE_TARGET.test(target))) end = i;
    else if (line !== '' && !line.startsWith('#') && !line.startsWith('//')) break;
  }
  return lines.slice(0, end);
}

/**
 * Collects a `< {% ... %}` / `> {% ... %}` script block starting at
 * `startIndex`, handling both the same-line-close and multi-line forms.
 * Returns the raw script text (never eval'd — see http-file.ts module docs
 * on script handling) and the index of the first line after the block.
 */
function collectScriptBlock(
  lines: string[],
  startIndex: number
): { content: string; nextIndex: number } {
  const openLine = lines[startIndex]!;
  const openMatch = SCRIPT_OPEN.exec(openLine.trim());
  const collected: string[] = [];
  const remainder = openMatch?.[2] ?? '';

  const sameLineClose = remainder.indexOf('%}');
  if (sameLineClose !== -1) {
    const text = remainder.slice(0, sameLineClose).trim();
    if (text) collected.push(text);
    return { content: collected.join('\n').trim(), nextIndex: startIndex + 1 };
  }
  if (remainder.trim()) collected.push(remainder);

  let i = startIndex + 1;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const closeAt = line.indexOf('%}');
    if (closeAt !== -1) {
      const before = line.slice(0, closeAt);
      if (before.trim()) collected.push(before);
      i++;
      break;
    }
    collected.push(line);
  }
  return { content: collected.join('\n').trim(), nextIndex: i };
}

function splitUrlAndParams(rawUrl: string): { url: string; params: KeyValue[] } {
  const qIndex = rawUrl.indexOf('?');
  if (qIndex === -1) return { url: rawUrl, params: [] };
  const base = rawUrl.slice(0, qIndex);
  const queryString = rawUrl.slice(qIndex + 1);
  const params: KeyValue[] = queryString
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const eqIdx = pair.indexOf('=');
      const key = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
      const value = eqIdx === -1 ? '' : pair.slice(eqIdx + 1);
      return { id: uuid(), key, value, enabled: true, ...(eqIdx === -1 ? { nameOnly: true } : {}) };
    });
  return { url: base, params };
}

function inferBodyType(contentType: string | undefined, bodyText: string): BodyType {
  if (!bodyText) return 'none';
  const ct = contentType?.toLowerCase() ?? '';
  if (ct.includes('json')) return 'json';
  if (ct.includes('xml')) return 'xml';
  if (ct.includes('x-www-form-urlencoded')) return 'x-www-form-urlencoded';
  return 'text';
}

/**
 * The body as both tools send it: a multipart one with CRLF line ends, a form one
 * with the line breaks around its `&` taken out.
 */
function convertBody(contentType: string | undefined, text: string): HttpRequest['body'] {
  if (text && /^multipart\//i.test(contentType ?? '')) {
    const raw = `${text.replace(/\r?\n/g, '\r\n')}\r\n`;
    const parts = /form-data/i.test(contentType ?? '') ? parseMultipartText(raw) : undefined;
    // A file included with `< ./path` is already reported as not read.
    return parts
      ? { type: 'form-data', formData: multipartFormRows(parts, () => {}) }
      : { type: 'text', raw };
  }
  const type = inferBodyType(contentType, text);
  if (type === 'none') return { type };
  const raw =
    type === 'x-www-form-urlencoded'
      ? text.replace(/\n[ \t]*&/g, '&').replace(/&[ \t]*\n[ \t]*/g, '&')
      : text;
  return { type, raw };
}

/** `user password` or `user:password`; a `{{var}}` counts as one word. */
const PLAIN_CREDENTIALS =
  /^(basic|digest)\s+((?:\{\{[^{}]*\}\}|[^\s:{}="])+)(?:\s+|:)(\S(?:.*\S)?)$/i;

/** Both tools take the name and password as they are in an Authorization header, and encode them. */
function takeAuth(headers: KeyValue[]): AuthConfig {
  const at = headers.findIndex((h) => h.key.toLowerCase() === 'authorization');
  const [, scheme, username, password] = PLAIN_CREDENTIALS.exec(headers[at]?.value ?? '') ?? [];
  if (!scheme || !username || !password) return { type: 'none' };
  headers.splice(at, 1);
  return scheme.toLowerCase() === 'basic'
    ? { type: 'basic', basic: { username, password } }
    : { type: 'digest', digest: { username, password } };
}

function trackDynamicVars(text: string, counts: Map<string, number>): void {
  if (!text) return;
  for (const match of text.matchAll(DYNAMIC_VAR)) {
    const name = match[1]!;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
}
