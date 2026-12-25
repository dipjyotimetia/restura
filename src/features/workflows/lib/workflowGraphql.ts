import { collectOwsCalls, type OwsBindings } from '@shared/ows/bindings';
import { getGraphqlOperation } from '@shared/ows/graphql-operation';
import type { OwsWorkflow } from '@shared/ows/workflow-profile';
import type { CollectionItem, HttpRequest } from '@/types';
import { findRequestByReference } from './collectionHelpers';

export interface WorkflowGraphqlMutation {
  taskPath: string;
  name: string;
}

/** Find every saved GraphQL mutation before the runner is allowed to dispatch. */
export function findWorkflowGraphqlMutations(
  workflow: OwsWorkflow,
  bindings: OwsBindings,
  items: CollectionItem[]
): WorkflowGraphqlMutation[] {
  const mutations: WorkflowGraphqlMutation[] = [];
  for (const { taskPath } of collectOwsCalls(workflow)) {
    const binding = bindings.tasks[taskPath];
    if (!binding || !('protocol' in binding) || binding.protocol !== 'graphql') continue;
    const request = findRequestByReference(items, binding.resourceId);
    if (request?.type !== 'http') continue;
    let operation: ReturnType<typeof getGraphqlOperation>;
    try {
      operation = getGraphqlOperation(request as HttpRequest);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'invalid GraphQL document';
      throw new Error(`Workflow GraphQL binding ${binding.resourceId} is invalid: ${message}`);
    }
    if (operation.kind === 'mutation') {
      mutations.push({ taskPath, name: operation.name ?? binding.resourceId });
    }
  }
  return mutations;
}
