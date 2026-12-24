/** True when `target` is the packaged page `current` loading itself again (the hash route may differ). */
export function isSameDocumentReload(current: string, target: string): boolean {
  if (!current.startsWith('file:')) return false;
  const withoutHash = (url: string) => url.replace(/#.*$/s, '');
  return withoutHash(current) === withoutHash(target);
}
