/**
 * A collection's environments as OpenCollection `config.environments` entries
 * (pure). Nothing written here holds a secret value.
 */

import { redactVariableValue } from '../collections/postman/text-redaction';
import type { Collection, Environment, ScopedVariable } from '../types';
import { COLLECTION_VARIABLES_ENTRY } from './environment-names';
import type { OpenCollection } from './schemas';

const PRIVATE_VARIABLES_EXTENSION = 'x-restura-private-variables';

type OcEnvironment = NonNullable<NonNullable<OpenCollection['config']>['environments']>[number];
type OcVariable = NonNullable<OcEnvironment['variables']>[number];

/**
 * Secret ones go without a value. So does one whose value is held back because
 * of its name (`password`): marked secret, the person who gets the file is asked for it.
 */
function variableToOC(variable: ScopedVariable): OcVariable {
  const common = {
    ...(variable.description ? { description: variable.description } : {}),
    ...(variable.enabled ? {} : { disabled: true }),
  };
  const value = redactVariableValue(variable.key, variable.value);
  const isHeldBack = value === '' && variable.value !== '';
  return variable.secret || variable.secretRef !== undefined || isHeldBack
    ? { name: variable.key, secret: true, ...common }
    : { name: variable.key, value, ...common };
}

function environmentToOC(environment: Environment, base: Environment | undefined): OcEnvironment {
  const variables = environment.variables.filter((v) => !v.private).map(variableToOC);
  return {
    name: environment.name,
    ...(base ? { extends: base.name } : {}),
    ...(variables.length > 0 ? { variables } : {}),
  };
}

function privateNames(environment: string, variables: readonly ScopedVariable[] | undefined) {
  const names = (variables ?? []).filter((v) => v.private).map((v) => v.key);
  return names.length > 0 ? [{ environment, names }] : [];
}

/**
 * `oc` with the environments that `collection` owns after its first entry, and
 * the names of private variables. Returns `oc` itself when there is nothing to
 * add, and never changes it: it can be the document that the store keeps.
 */
export function withEnvironments(
  oc: OpenCollection,
  collection: Collection,
  environments: readonly Environment[]
): OpenCollection {
  const owned = environments.filter(({ collectionId }) => collectionId === collection.id);
  const privateVariables = [
    ...privateNames(COLLECTION_VARIABLES_ENTRY, collection.variables),
    ...owned.flatMap(({ name, variables }) => privateNames(name, variables)),
  ];
  if (owned.length === 0 && privateVariables.length === 0) return oc;

  const byId = new Map(owned.map((environment) => [environment.id, environment]));
  const first = oc.config?.environments?.[0] ?? { name: COLLECTION_VARIABLES_ENTRY };
  const named = owned.map((environment) =>
    environmentToOC(
      environment,
      environment.parentId === undefined ? undefined : byId.get(environment.parentId)
    )
  );
  const { [PRIVATE_VARIABLES_EXTENSION]: _previous, ...others } = (oc.extensions ?? {}) as Record<
    string,
    unknown
  >;
  const extensions = {
    ...others,
    ...(privateVariables.length > 0 ? { [PRIVATE_VARIABLES_EXTENSION]: privateVariables } : {}),
  };
  const { extensions: _extensions, ...rest } = oc;
  return {
    ...rest,
    config: { ...oc.config, environments: [first, ...named] },
    ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
  } as OpenCollection;
}
