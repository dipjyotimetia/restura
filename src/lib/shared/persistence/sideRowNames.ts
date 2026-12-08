/**
 * Rows set aside next to a store's live row (`<persistName>__invalid-…`, see
 * persistence/sideRows). No store hydrates from them: peers never latch one
 * stale or rehydrate for it, and backups do not count them as user data.
 * Dependency-free so writeCoordination, backup and sideRows can share it.
 */
export function isSideRowName(name: string): boolean {
  return name.includes('__invalid-') || name.endsWith('__invalid');
}
