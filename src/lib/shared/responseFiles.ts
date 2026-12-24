import { extensionForContentType } from './binaryBody';

type HeaderEntry = [string, string | string[]];

/** Headers whose name or any value contains `needle` (case-insensitive). */
export function filterHeaders(entries: HeaderEntry[], needle: string): HeaderEntry[] {
  const q = needle.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter(([key, value]) =>
    [key, ...(Array.isArray(value) ? value : [value])].some((v) => v.toLowerCase().includes(q))
  );
}

/** `Name: value` lines; multi-value headers (e.g. set-cookie) get one line each. */
export function headersToText(entries: HeaderEntry[]): string {
  return entries
    .flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((v) => `${key}: ${v}`))
    .join('\n');
}

const TEXT_EXT: Record<string, string> = {
  json: 'json',
  xml: 'xml',
  html: 'html',
  javascript: 'js',
  css: 'css',
  yaml: 'yaml',
};

/** File extension for a downloaded body. */
export function downloadExtension(
  contentType: string,
  options: { isBase64: boolean; language: string; isCsv: boolean }
): string {
  if (options.isBase64) return extensionForContentType(contentType);
  if (options.isCsv) return 'csv';
  return TEXT_EXT[options.language] ?? 'txt';
}

/** MIME type for a downloaded body: the response's own, else a text default. */
export function downloadMime(contentType: string, isBase64: boolean): string {
  if (contentType.trim()) return contentType;
  return isBase64 ? 'application/octet-stream' : 'text/plain;charset=utf-8';
}

/** Path separators, control, direction-override and reserved characters removed. */
function safeFileText(text: string): string {
  return text
    .split(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]+/)
    .filter((part) => !/^\s*\.*\s*$/.test(part))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Safe file name from the request name, length capped. */
export function downloadFileName(requestName: string | undefined, extension: string): string {
  const base = safeFileText(requestName ?? '')
    .slice(0, 80)
    .trim();
  return `${base || 'response'}.${extension}`;
}

/**
 * The file name a server suggests in `Content-Disposition` (RFC 6266):
 * `filename*` before `filename`. It is untrusted, so only the last path segment
 * is kept, without characters a file system reserves and without leading dots.
 */
export function contentDispositionFileName(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const params = header.matchAll(/;\s*(filename\*?)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]*))/gi);
  const names = new Map<string, string>();
  for (const [, param = '', quoted, token = ''] of params) {
    const value = quoted?.replace(/\\(.)/g, '$1') ?? token.trim();
    names.set(param.toLowerCase(), value);
  }
  const name = decodeExtValue(names.get('filename*')) ?? names.get('filename');
  const safe = safeFileText(name?.split(/[/\\]/).pop() ?? '').replace(/^\.+|[. ]+$/g, '');
  if (!safe) return undefined;
  const dot = safe.lastIndexOf('.');
  const extension = dot > 0 && safe.length - dot <= 12 ? safe.slice(dot) : '';
  return safe.slice(0, safe.length - extension.length).slice(0, 120) + extension;
}

/** RFC 8187 `UTF-8''na%C3%AFve.txt`; undefined when it is not valid. */
function decodeExtValue(value: string | undefined): string | undefined {
  const [, charset = '', encoded = ''] = /^([^']*)'[^']*'(.*)$/.exec(value ?? '') ?? [];
  try {
    if (/^utf-8$/i.test(charset)) return decodeURIComponent(encoded);
    if (!/^iso-8859-1$/i.test(charset)) return undefined;
    return encoded.replace(/%([0-9a-f]{2})/gi, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    );
  } catch {
    return undefined;
  }
}
