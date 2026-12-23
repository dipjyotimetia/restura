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

describe('useRuntimeVariablesStore.absorb — the last write wins', () => {
  beforeEach(() => useRuntimeVariablesStore.setState({ byScope: { k: { token: 'old' } } }));

  it('a value saved to the environment or collection replaces the session one', () => {
    const { absorb } = useRuntimeVariablesStore.getState();
    // Nowhere to save it: the session value stays.
    absorb({ runtimeKey: 'k' }, { test: phase({ environmentMutations: { token: 'new' } }) });
    expect(held()).toEqual({ token: 'old' });
    absorb(
      { runtimeKey: 'k', environmentId: 'e' },
      { preRequest: phase({ environmentMutations: { token: 'new' } }) }
    );
    expect(held()).toEqual({});
  });

  it('keeps new values and forgets one the script unset', () => {
    useRuntimeVariablesStore.getState().absorb(
      { runtimeKey: 'k' },
      {
        test: phase({
          responseVariables: [
            { name: 'token', scope: 'runtime', set: true },
            { name: 'id', scope: 'runtime', set: true },
          ],
          runtimeWrites: { id: '7' },
        }),
      }
    );
    expect(held()).toEqual({ id: '7' });
  });

  it('a send that sets nothing changes nothing', () => {
    const before = useRuntimeVariablesStore.getState();
    before.absorb({ runtimeKey: 'k' }, undefined);
    expect(useRuntimeVariablesStore.getState()).toBe(before);
  });
});
