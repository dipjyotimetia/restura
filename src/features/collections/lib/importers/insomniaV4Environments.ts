import { v4 as uuidv4 } from 'uuid';
import type { Environment, InsomniaResource, KeyValue } from '@/types';
import { withoutEnvironmentParentCycles } from './environmentTree';

/**
 * Maps Insomnia v4 environment resources to Restura environments, keeping the
 * tree. Original resource ids are only used while mapping parent links;
 * generated ids keep Restura's persistence invariant. Each resource gets its
 * own id, so a repeated `_id` does not merge two environments, and a parent
 * link resolves to the first resource with that `_id`. Self-parented or
 * looping links are cut: such an environment never resolves a base and could
 * never be deleted.
 */
export function importInsomniaV4Environments(
  environments: InsomniaResource[],
  baseEnv: InsomniaResource | undefined,
  collectionId: string,
  toVariables: (data: Record<string, unknown>) => KeyValue[]
): Environment[] {
  const generatedIds = environments.map(() => uuidv4());
  const environmentIds = new Map<string, string>();
  for (const [index, environment] of environments.entries()) {
    if (!environmentIds.has(environment._id)) {
      environmentIds.set(environment._id, generatedIds[index]!);
    }
  }
  return withoutEnvironmentParentCycles(
    environments.map((environment, index): Environment => {
      const id = generatedIds[index]!;
      const parentId =
        environment !== baseEnv && environment.parentId
          ? environmentIds.get(environment.parentId)
          : undefined;
      return {
        id,
        name: environment.name || 'Imported Environment',
        collectionId,
        ...(parentId && parentId !== id ? { parentId } : {}),
        variables:
          environment.data && typeof environment.data === 'object'
            ? toVariables(environment.data)
            : [],
      };
    })
  );
}
