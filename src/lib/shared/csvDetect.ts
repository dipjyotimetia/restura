/**
 * CSV detection for the response viewer's Table view. Kept apart from
 * `csvParser` (Papa Parse) so the response viewer can decide whether to offer
 * the table without loading the parser, which loads with the lazy table.
 *
 * Detection is deliberately conservative: an explicit `text/csv` (or tsv)
 * content type always qualifies, and otherwise we sniff a `text/plain` /
 * unknown body for a consistent delimiter across its first few lines. This
 * catches APIs that serve CSV as `text/plain` without false-positiving on prose.
 */
const SNIFF_LINES = 5;
const SNIFF_CHARS = 64 * 1024;
const DELIMITERS = [',', '\t', ';', '|'] as const;

function contentTypeIsCsv(contentType: string | undefined): boolean {
  if (!contentType) return false;
  const essence = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    essence === 'text/csv' ||
    essence === 'application/csv' ||
    essence === 'text/tab-separated-values'
  );
}

/**
 * Heuristic for delimiter-separated text masquerading as text/plain.
 * Requires ≥2 lines, each carrying the same (non-zero) count of a single
 * delimiter — which prose almost never satisfies.
 */
export function looksLikeCsv(body: string): boolean {
  // Only the start of a body can matter, and splitting a 50 MB one takes seconds.
  const head = body.slice(0, SNIFF_CHARS);
  const lines = head
    .split(/\r?\n/)
    .slice(0, head.length < body.length ? -1 : undefined)
    .filter((l) => l.trim().length > 0)
    .slice(0, SNIFF_LINES);
  if (lines.length < 2) return false;

  for (const delim of DELIMITERS) {
    const counts = lines.map((l) => l.split(delim).length - 1);
    const first = counts[0] ?? 0;
    if (first >= 1 && counts.every((c) => c === first)) return true;
  }
  return false;
}

/**
 * Whether to offer a CSV table for this response. Explicit CSV content types
 * always qualify; text/plain (or absent) bodies must pass the sniff test.
 */
export function isCsvResponse(contentType: string | undefined, body: string): boolean {
  if (contentTypeIsCsv(contentType)) return true;
  const essence = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const plainish = essence === '' || essence === 'text/plain';
  return plainish && looksLikeCsv(body);
}
