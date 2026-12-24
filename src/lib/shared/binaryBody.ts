/**
 * Renderer-side helpers for `Response.bodyEncoding === 'base64'` bodies.
 * The proxy base64-encodes binary responses (see shared/protocol/binary.ts);
 * the renderer decodes here to build Blobs for download or preview.
 */

/** Decode a base64 string to raw bytes. Tolerates an accidental data: prefix. */
export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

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
