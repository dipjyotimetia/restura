/** `{2: 0.8, 3: 0.95}` → `in 2 tries 80%, in 3 tries 95%`. One try is the pass rate itself. */
function byTries(values: Record<number, number>): string {
  return Object.entries(values)
    .map(([k, v]) => [Number(k), v] as const)
    .filter(([k, v]) => k > 1 && Number.isFinite(v))
    .sort(([a], [b]) => a - b)
    .map(([k, v]) => `in ${k} tries ${Math.round(v * 100)}%`)
    .join(', ');
}

/**
 * How often a repeated task passes, in plain words: at least once (pass@k) and
 * every time (pass^k). Empty when there was only one try.
 */
export function formatReliability(
  passAtK: Record<number, number>,
  passToK: Record<number, number>
): string[] {
  const once = byTries(passAtK);
  const always = byTries(passToK);
  return [
    ...(once ? [`Passes at least once: ${once}`] : []),
    ...(always ? [`Passes every time: ${always}`] : []),
  ];
}
