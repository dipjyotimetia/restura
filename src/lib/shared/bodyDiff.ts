import { diffLines, type LineDiff } from './line-diff';
import { formatJsonLossless, indentCutJson } from './losslessJson';

/** Bodies above this aren't reformatted (parsing would stall the dialog). */
const FORMAT_MAX = 1_000_000;

const looksLikeJson = (body: string) => /^\s*[{[]/.test(body);

/**
 * Pretty-print a JSON body so the line diff shows the fields that changed,
 * not one changed minified line. Non-JSON or oversized bodies pass through.
 */
export function prettyForDiff(body: string): string {
  if (body.length > FORMAT_MAX || !looksLikeJson(body)) return body;
  const kept = keptPart(body);
  // Cut JSON does not parse, so it is only indented.
  return kept === undefined
    ? formatJsonLossless(body)
    : `${indentCutJson(kept)}${body.slice(kept.length)}`;
}

/** A stored body cut short (`truncateForPersist`), without its marker. */
function keptPart(body: string): string | undefined {
  const marker = /…\[truncated \d+ chars\]$/.exec(body);
  return marker ? body.slice(0, marker.index) : undefined;
}

/** Line diff of two bodies. When one was stored cut short, both are cut alike. */
export function diffBodies(left: string, right: string): LineDiff & { comparedChars?: number } {
  const [keptLeft, keptRight] = [keptPart(left), keptPart(right)];
  if (keptLeft === undefined && keptRight === undefined) {
    return diffLines(prettyForDiff(left), prettyForDiff(right));
  }
  const comparedChars = Math.min(
    keptLeft?.length ?? Number.POSITIVE_INFINITY,
    keptRight?.length ?? Number.POSITIVE_INFINITY
  );
  const [a, b] = [
    (keptLeft ?? left).slice(0, comparedChars),
    (keptRight ?? right).slice(0, comparedChars),
  ];
  const json = looksLikeJson(a) && looksLikeJson(b);
  return {
    ...(json ? diffLines(indentCutJson(a), indentCutJson(b)) : diffLines(a, b)),
    comparedChars,
  };
}
