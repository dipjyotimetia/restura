/**
 * The active environment's own values (base + sub-environment, no globals,
 * collection or folder values) for a request owned by `collectionId`. Backs
 * `pm.environment.get/has`, which in Postman read the environment scope only.
 * Mirrors the environment part of `buildActiveRequestVariableResolution`: a
 * collection-scoped environment applies only to its own collection, and a
 * SecretRef-backed row is left out (the renderer never holds its plaintext).
 */

import { buildValueMap } from '@/lib/shared/variableScopes';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';

export function activeEnvironmentValues(collectionId: string | undefined): Record<string, string> {
  const [baseEnvironment, subEnvironment] = useEnvironmentStore
    .getState()
    .getActiveEnvironmentChain()
    .filter(
      (environment) =>
        environment.collectionId === undefined || environment.collectionId === collectionId
    );
  const values = buildValueMap({
    baseEnvironment: baseEnvironment?.variables,
    subEnvironment: subEnvironment?.variables,
  });
  for (const scope of [baseEnvironment?.variables, subEnvironment?.variables]) {
    for (const variable of scope ?? []) {
      const key = variable.key?.trim();
      if (!variable.enabled || !key) continue;
      if (variable.secretRef !== undefined) delete values[key];
      else values[key] = variable.value;
    }
  }
  return values;
}
