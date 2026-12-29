/** Keys from the text itself; repeats get an occurrence suffix so keys stay unique. */
export function withStableKeys(texts: readonly string[]): Array<{ key: string; text: string }> {
  const seen = new Map<string, number>();
  return texts.map((text) => {
    const n = (seen.get(text) ?? 0) + 1;
    seen.set(text, n);
    return { key: n === 1 ? text : `${text}#${n}`, text };
  });
}
