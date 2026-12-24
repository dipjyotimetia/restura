import { LosslessNumber } from './losslessJson';

/** One step into a JSON value: an object key or an array index. */
export type JsonPathSegment = string | number;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * JSONPath for a node, in the syntax the response JSONPath box accepts
 * (jsonpath-plus): `$.user.tags[0]`, with bracket quoting for keys that
 * aren't plain identifiers (`$['content-type']`).
 */
export function jsonPathFor(segments: readonly JsonPathSegment[]): string {
  let path = '$';
  for (const segment of segments) {
    if (typeof segment === 'number') path += `[${segment}]`;
    else if (IDENTIFIER.test(segment)) path += `.${segment}`;
    else path += `['${segment.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}']`;
  }
  return path;
}

/** Short one-line preview of a JSON value for a collapsed/leaf tree row. */
export function previewJson(value: unknown): string {
  if (value instanceof LosslessNumber) return value.toString();
  if (Array.isArray(value)) return `Array(${value.length})`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    return `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''}}`;
  }
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

/**
 * Why a JSONPath being typed can't be read yet, or undefined when it looks
 * complete. jsonpath-plus takes `$[` for the whole document, so the box has to
 * catch what is unfinished itself.
 */
export function jsonPathProblem(path: string): string | undefined {
  const text = path.trim();
  // A regular expression in a filter may hold any brackets and quotes.
  if (/\?\(.*\//.test(text)) return undefined;
  const closers: string[] = [];
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (closers.length > 0 && (ch === "'" || ch === '"')) quote = ch;
    else if (ch === '[' || ch === '(') closers.push(ch === '[' ? ']' : ')');
    else if (ch === ']' || ch === ')') {
      if (closers.pop() !== ch) return `Invalid path: unexpected ${ch}`;
    }
  }
  if (quote) return `Incomplete path: missing a closing ${quote}`;
  const missing = closers.pop();
  if (missing) return `Incomplete path: missing a closing ${missing}`;
  if (/\[\s*\]/.test(text)) return 'Incomplete path: add an index, a name or * between [ and ]';
  if (text.endsWith('.')) return 'Incomplete path: add a name or * after the dot';
  return undefined;
}
