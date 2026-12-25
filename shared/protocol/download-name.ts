/** File names for a downloaded response body. Everything a server says here is untrusted. */

/** A reasonable file extension for a binary content type, for download naming. */
export function extensionForContentType(contentType: string): string {
  const essence = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'image/x-icon': 'ico',
    'application/pdf': 'pdf',
    'application/zip': 'zip',
    'application/gzip': 'gz',
    'audio/mpeg': 'mp3',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
    'font/woff2': 'woff2',
    'image/vnd.microsoft.icon': 'ico',
    'image/svg+xml': 'svg',
    'audio/x-wav': 'wav',
    'application/x-7z-compressed': '7z',
    'application/vnd.rar': 'rar',
    'application/x-gzip': 'gz',
    'application/x-bzip2': 'bz2',
    'application/java-archive': 'jar',
    'application/msword': 'doc',
    'application/vnd.ms-excel': 'xls',
    'application/vnd.ms-powerpoint': 'ppt',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  };
  if (map[essence]) return map[essence];
  // A short plain subtype (`font/ttf`, `application/x-tar`) is its own extension.
  // Anything else (`octet-stream`, `x-protobuf`) would only make one up.
  const sub = /^[^/]+\/(?:x-)?([a-z0-9]{2,5})$/.exec(essence)?.[1];
  return sub ?? 'bin';
}

/** Path separators, control, direction-override and reserved characters removed. */
export function safeFileText(text: string): string {
  return text
    .split(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]+/)
    .filter((part) => !/^\s*\.*\s*$/.test(part))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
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
  return cutBytes(safe.slice(0, safe.length - extension.length), extension) + extension;
}

/** File systems allow 255 bytes a name; the rest is for the `.part` of a running download. */
const MAX_NAME_BYTES = 200;

/** As many whole characters of `stem` as fit next to `extension`. */
function cutBytes(stem: string, extension = ''): string {
  const encoder = new TextEncoder();
  let left = MAX_NAME_BYTES - encoder.encode(extension).length;
  let kept = '';
  for (const char of stem) {
    left -= encoder.encode(char).length;
    if (left < 0) break;
    kept += char;
  }
  return kept.trimEnd();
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

const TEXT_EXTENSIONS: Record<string, string> = {
  'application/json': 'json',
  'application/x-ndjson': 'ndjson',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'text/html': 'html',
  'text/plain': 'txt',
  'text/csv': 'csv',
};

/**
 * The name to offer in the save dialog: the server's own, else the last part of
 * the URL's path, else `response`, with an extension from the content type when
 * the path has none.
 */
export function suggestedFileName(
  url: string,
  headers: { disposition: string | undefined; contentType: string | undefined }
): string {
  const named = contentDispositionFileName(headers.disposition);
  if (named) return named;
  const essence = (headers.contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const last = lastPathSegment(url);
  // An extension has a letter in it: `v1.2` has none.
  if (/\.(?=[a-z0-9]*[a-z])[a-z0-9]{1,8}$/i.test(last)) return last;
  return `${last || 'response'}.${TEXT_EXTENSIONS[essence] ?? extensionForContentType(essence)}`;
}

function lastPathSegment(url: string): string {
  const raw = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
  let text = raw;
  try {
    text = decodeURIComponent(raw);
  } catch {
    // Not valid percent-encoding: keep it as sent.
  }
  // The end is kept: that is where an extension is.
  const reversed = [...safeFileText(text).replace(/^\.+/, '')].reverse().join('');
  return [...cutBytes(reversed)].reverse().join('').trim();
}
