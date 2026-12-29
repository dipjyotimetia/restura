/**
 * Environment edit / destructive tools. Secrets are never written by the
 * agent: `request_secret_variable` has the user type the value.
 */

import {
  canCreateEnvironment,
  canEditEnvironment,
  setEnvironmentConsent,
} from '@shared/mcp-server/consent';
import type { ControlToolInput } from '@shared/mcp-server/control-tools';
import { v4 as uuidv4 } from 'uuid';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import type { Environment } from '@/types';
import { line } from '../cardText';
import { type CredentialLines, movedCredentialLines, secretLines } from '../credentialGuard';
import { containsPlaceholder } from '../savedRedaction';
import {
  editableEnvironment,
  fingerprint,
  grant,
  restoreEnvironment,
  sendContext,
  UndoConflictError,
} from './editShared';
import { refuse, SETTINGS_HINT, type ToolImpl } from './types';

/**
 * Card lines for the credentials that go somewhere new when `edited` takes the
 * place of the saved environment, or is added. Checked for the user's next Send
 * and for a later switch to the edited environment or one built on it, so an
 * edit to an inactive environment cannot pre-arm a redirect either.
 */
function environmentEditCredentials(edited: Environment, key?: string): CredentialLines {
  const { environments, activeEnvironmentId, globals } = sendContext();
  const isNew = !environments.some((e) => e.id === edited.id);
  const after = isNew
    ? [...environments, edited]
    : environments.map((e) => (e.id === edited.id ? edited : e));
  // Switching to a new one is asked when that happens.
  const later = isNew
    ? []
    : [edited.id, ...environments.filter((e) => e.parentId === edited.id).map((e) => e.id)];
  return movedCredentialLines(
    useCollectionStore.getState().collections,
    { environments, activeEnvironmentId },
    { environments: after, activeEnvironmentId },
    globals,
    {
      actives: [...new Set([activeEnvironmentId, ...later])],
      ...(key === undefined ? {} : { edit: { environmentId: edited.id, key } }),
    }
  );
}

const createEnvironment: ToolImpl<ControlToolInput<'create_environment'>> = (input, env) => {
  if (
    !canCreateEnvironment(
      env.settings.consent,
      new Set(useEnvironmentStore.getState().environments.map((e) => e.id))
    )
  ) {
    return refuse(
      `Creating environments is not allowed: no environment is shared for editing. ${SETTINGS_HINT}`
    );
  }
  const variables = input.variables ?? [];
  if (containsPlaceholder(variables.map((v) => v.value))) {
    return refuse(
      'A variable value is a redaction placeholder such as "(secret)". Leave secrets out and use request_secret_variable.'
    );
  }
  const store = useEnvironmentStore.getState();
  const environment: Environment = {
    ...store.createNewEnvironment(input.name),
    variables: variables.map((v) => ({ id: uuidv4(), key: v.key, value: v.value, enabled: true })),
  };
  // A value can name one of the user's secrets.
  const credentials = environmentEditCredentials(environment);
  return {
    title: line`Create environment “${input.name}”`,
    details: [
      ...(variables.length > 0 ? [line`Variables: ${variables.map((v) => v.key).join(', ')}`] : []),
      ...credentials.top,
      ...credentials.rest,
    ],
    alwaysAsk: credentials.top.length > 0,
    run: () => {
      useEnvironmentStore.getState().addEnvironment(environment);
      grant((c) => setEnvironmentConsent(c, environment.id, 'edit'));
      return {
        data: { environmentId: environment.id, name: environment.name },
        summary: `Created environment “${environment.name}”`,
        undo: restoreEnvironment(undefined, environment.id),
      };
    },
  };
};

const setEnvironmentVariable: ToolImpl<ControlToolInput<'set_environment_variable'>> = (
  input,
  env
) => {
  const environment = editableEnvironment(input.environmentId, env);
  if ('refused' in environment) return environment;
  if (containsPlaceholder(input.value)) {
    return refuse(
      'The value is a redaction placeholder such as "(secret)", not a real value. Use request_secret_variable for secrets.'
    );
  }
  const existing = environment.variables.find((v) => v.key === input.key);
  if (existing?.secret || existing?.secretRef) {
    return refuse(
      `“${input.key}” is a secret variable. Use request_secret_variable so the user types the value.`
    );
  }
  const added = { id: 'new', key: input.key, enabled: true };
  const written = {
    ...(existing ?? added),
    value: input.value,
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
  };
  const others = environment.variables.filter((v) => v.id !== existing?.id);
  const credentials = environmentEditCredentials(
    { ...environment, variables: [...others, written] },
    input.key
  );
  return {
    title: line`${existing ? 'Update' : 'Add'} variable “${input.key}”`,
    details: [
      line`In environment “${environment.name}”`,
      ...credentials.top,
      line`Value: ${input.value}`,
      ...credentials.rest,
    ],
    // The user's next Send would carry credentials to an agent-chosen origin.
    alwaysAsk: credentials.top.length > 0,
    fingerprint: fingerprint(environment),
    run: () => {
      const snapshot = structuredClone(environment);
      const store = useEnvironmentStore.getState();
      if (existing) {
        store.updateVariable(environment.id, existing.id, {
          value: input.value,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        });
      } else {
        store.addVariable(environment.id, {
          id: uuidv4(),
          key: input.key,
          value: input.value,
          enabled: input.enabled ?? true,
        });
      }
      return {
        data: { environmentId: environment.id, key: input.key },
        summary: `Set “${input.key}” in “${environment.name}”`,
        undo: restoreEnvironment(snapshot),
      };
    },
  };
};

const requestSecretVariable: ToolImpl<ControlToolInput<'request_secret_variable'>> = (
  input,
  env
) => {
  const environment = editableEnvironment(input.environmentId, env);
  if ('refused' in environment) return environment;
  const existing = environment.variables.find((v) => v.key === input.key);
  if (existing?.secretRef) {
    return refuse(
      `“${input.key}” is stored in the desktop keychain; the user manages it in Restura.`
    );
  }
  // The value is not known yet, only that it is secret from now on.
  const added = { id: 'new', key: input.key, value: '', enabled: true };
  const others = environment.variables.filter((v) => v.id !== existing?.id);
  const edited = {
    ...environment,
    variables: [...others, { ...(existing ?? added), secret: true, enabled: true }],
  };
  const { environments, globals } = sendContext();
  const { top, rest } = secretLines(input.key, useCollectionStore.getState().collections, {
    environments: environments.map((e) => (e.id === edited.id ? edited : e)),
    activeEnvironmentId: edited.id,
    globals,
  });
  const uses = [...top, ...rest];
  return {
    title: line`Secret “${input.key}” for “${environment.name}”`,
    details: uses,
    secretPrompt: {
      uses,
      environmentName: line`“${environment.name}”`,
      key: line`“${input.key}”`,
      reason: line`${input.reason}`,
    },
    run: ({ secretValue }) => {
      if (secretValue === undefined) throw new Error('No value was entered.');
      const snapshot = structuredClone(environment);
      const store = useEnvironmentStore.getState();
      if (existing) {
        store.updateVariable(environment.id, existing.id, {
          value: secretValue,
          secret: true,
          enabled: true,
        });
      } else {
        store.addVariable(environment.id, {
          id: uuidv4(),
          key: input.key,
          value: secretValue,
          enabled: true,
          secret: true,
        });
      }
      return {
        // The value never goes back to the agent.
        data: {
          environmentId: environment.id,
          key: input.key,
          set: true,
          reference: `{{${input.key}}}`,
        },
        summary: `User set secret “${input.key}” in “${environment.name}”`,
        undo: restoreEnvironment(snapshot),
      };
    },
  };
};

const setActiveEnvironment: ToolImpl<ControlToolInput<'set_active_environment'>> = (input, env) => {
  const store = useEnvironmentStore.getState();
  const target = input.environmentId
    ? store.environments.find((e) => e.id === input.environmentId)
    : undefined;
  // Switching changes which credentials the user's own next Send uses, so it
  // needs edit access — on the target, and on the environment it replaces.
  if (input.environmentId && (!target || !canEditEnvironment(env.settings.consent, target.id))) {
    return refuse(
      `Environment not found or not shared for editing: ${input.environmentId}. ${SETTINGS_HINT}`
    );
  }
  const active = store.activeEnvironmentId;
  if (active && active !== target?.id && !canEditEnvironment(env.settings.consent, active)) {
    return refuse(
      `The active environment is not shared for editing, so it cannot be switched. ${SETTINGS_HINT}`
    );
  }
  const credentials = movedCredentialLines(
    useCollectionStore.getState().collections,
    store,
    { environments: store.environments, activeEnvironmentId: target?.id ?? null },
    sendContext().globals
  );
  return {
    title: target
      ? line`Switch to environment “${target.name}”`
      : line`Clear the active environment`,
    details: [...credentials.top, ...credentials.rest],
    // Switching can point a credentialed request at another origin.
    alwaysAsk: credentials.top.length > 0,
    run: () => {
      const previous = useEnvironmentStore.getState().activeEnvironmentId;
      useEnvironmentStore.getState().setActiveEnvironment(target?.id ?? null);
      return {
        data: { activeEnvironmentId: target?.id ?? null },
        summary: target ? `Switched to “${target.name}”` : 'Cleared the active environment',
        undo: () => {
          if (useEnvironmentStore.getState().activeEnvironmentId !== (target?.id ?? null)) {
            throw new UndoConflictError('The active environment');
          }
          useEnvironmentStore.getState().setActiveEnvironment(previous);
        },
      };
    },
  };
};

const deleteEnvironmentVariable: ToolImpl<ControlToolInput<'delete_environment_variable'>> = (
  input,
  env
) => {
  const environment = editableEnvironment(input.environmentId, env);
  if ('refused' in environment) return environment;
  const variable = environment.variables.find((v) => v.key === input.key);
  if (!variable) return refuse(`No variable “${input.key}” in “${environment.name}”`);
  const credentials = environmentEditCredentials(
    { ...environment, variables: environment.variables.filter((v) => v.id !== variable.id) },
    input.key
  );
  return {
    title: line`Delete variable “${input.key}”`,
    details: [
      line`From environment “${environment.name}”`,
      ...credentials.top,
      ...credentials.rest,
    ],
    alwaysAsk: credentials.top.length > 0,
    fingerprint: fingerprint(environment),
    run: () => {
      const snapshot = structuredClone(environment);
      useEnvironmentStore.getState().removeVariable(environment.id, variable.id);
      return {
        data: { deleted: input.key },
        summary: `Deleted “${input.key}” from “${environment.name}”`,
        undo: restoreEnvironment(snapshot),
      };
    },
  };
};

export const ENVIRONMENT_TOOLS = {
  create_environment: createEnvironment,
  set_environment_variable: setEnvironmentVariable,
  request_secret_variable: requestSecretVariable,
  set_active_environment: setActiveEnvironment,
  delete_environment_variable: deleteEnvironmentVariable,
} as const;
