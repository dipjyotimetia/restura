import type { ScriptResult } from '@shared/scripts/script-executor-types';
import { beforeEach, describe, expect, it } from 'vitest';
import { useRuntimeVariablesStore } from '../useRuntimeVariablesStore';

const phase = (extra: Partial<ScriptResult>): ScriptResult => ({
  success: true,
  logs: [],
  errors: [],
  variables: {},
  ...extra,
});
const held = () => useRuntimeVariablesStore.getState().byScope.k;

const nowhere = { runtimeKey: 'k', environmentId: undefined, collectionId: undefined };

describe('useRuntimeVariablesStore.absorb', () => {
  beforeEach(() => useRuntimeVariablesStore.setState({ byScope: { k: { token: 'old' } } }));

  it('a row that keeps the name elsewhere replaces the session value, if it was saved', () => {
    const { absorb } = useRuntimeVariablesStore.getState();
    const test = phase({
      responseVariables: [{ id: 'token', name: 'token', scope: 'environment', set: true }],
      environmentMutations: { token: 'new' },
    });
    absorb(nowhere, test);
    expect(held()).toEqual({ token: 'old' });
    absorb({ ...nowhere, environmentId: 'e' }, test);
    expect(held()).toEqual({});
  });

  it('a script write elsewhere leaves the session value', () => {
    const target = { ...nowhere, environmentId: 'e', collectionId: 'c' };
    const before = useRuntimeVariablesStore.getState();
    before.absorb(target, phase({ environmentMutations: { token: 'new' } }));
    before.absorb(target, undefined);
    expect(useRuntimeVariablesStore.getState()).toBe(before);
  });

  it('keeps new values and forgets one the script unset', () => {
    useRuntimeVariablesStore.getState().absorb(
      nowhere,
      phase({
        responseVariables: [
          { id: 'token', name: 'token', scope: 'runtime', set: true },
          { id: 'id', name: 'id', scope: 'runtime', set: true },
        ],
        runtimeWrites: { id: '7' },
      })
    );
    expect(held()).toEqual({ id: '7' });
  });
});
