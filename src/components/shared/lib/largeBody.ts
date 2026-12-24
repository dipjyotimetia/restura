/** Bodies up to this are shown whole. Above it the panel shows the start until asked for more. */
export const WHOLE_BODY_CHARS = 10 * 1024 * 1024;

/** How much of a larger body is shown at first; less when it is one long line. */
const PREVIEW_CHARS = 2 * 1024 * 1024;
const LONG_LINE_PREVIEW_CHARS = 256 * 1024;

/** The editor takes minutes over a line this long, or freezes over a body this large. */
const MAX_LINE_CHARS = 1024 * 1024;
const MAX_EDITOR_CHARS = 64 * 1024 * 1024;

/** Whether the editor can hold the whole body without stalling the window. */
export function canShowWhole(body: string): boolean {
  if (body.length > MAX_EDITOR_CHARS) return false;
  let start = 0;
  while (body.length - start > MAX_LINE_CHARS) {
    const end = body.indexOf('\n', start);
    if (end === -1 || end - start > MAX_LINE_CHARS) return false;
    start = end + 1;
  }
  return true;
}

/** The start of a large body, cut after a line. */
export function bodyPreview(body: string): string {
  const lastLine = body.lastIndexOf('\n', PREVIEW_CHARS);
  return body.slice(0, Math.max(lastLine, LONG_LINE_PREVIEW_CHARS));
}
