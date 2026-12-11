import type { Environment } from '@/types';

/**
 * Drop every imported environment's parent link that points at itself or
 * closes a loop (A → B → A), keeping the rest of the tree as written. A file
 * can declare either; once imported, such an environment never resolves a
 * base and can never be deleted (it is always somebody's child). The first
 * link that would revisit an environment on its own chain is cut, so the
 * environment that closes the loop becomes a base.
 */
export function withoutEnvironmentParentCycles(environments: Environment[]): Environment[] {
  const byId = new Map(environments.map((environment) => [environment.id, environment]));
  const cut = new Set<string>();
  for (const environment of environments) {
    const seen = new Set<string>([environment.id]);
    let current = environment;
    while (current.parentId !== undefined && !cut.has(current.id)) {
      const parent = byId.get(current.parentId);
      if (!parent) break;
      if (seen.has(parent.id)) {
        cut.add(current.id);
        break;
      }
      seen.add(parent.id);
      current = parent;
    }
  }
  if (cut.size === 0) return environments;
  return environments.map((environment) => {
    if (!cut.has(environment.id)) return environment;
    const { parentId: _dropped, ...base } = environment;
    return base;
  });
}
