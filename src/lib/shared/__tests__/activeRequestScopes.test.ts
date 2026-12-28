import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useRuntimeVariablesStore } from '@/store/useRuntimeVariablesStore';
import type { HttpRequest } from '@/types';
import {
  buildActiveRequestVariableResolution,
  collectionScopedResolver,
  createActiveRequestTextResolver,
  findAncestorFolderVariables,
} from '../activeRequestScopes';

function makeRequest(overrides: Partial<HttpRequest> = {}): HttpRequest {
  return {
    id: 'req',
    name: 'R',
    type: 'http',
    method: 'GET',
    url: 'https://x',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...overrides,
  };
}

describe('buildActiveRequestVariableResolution values', () => {
  beforeEach(() => {
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
    useGlobalsStore.setState({ vars: {} });
    useCollectionStore.setState({ collections: [] });
    useRequestStore.setState({ tabs: [], activeTabId: null });
    localStorage.clear();
  });

  it('merges env + globals + the active tab collection with correct precedence', () => {
    const env = useEnvironmentStore.getState().createNewEnvironment('E');
    useEnvironmentStore.getState().addEnvironment(env);
    useEnvironmentStore
      .getState()
      .addVariable(env.id, { id: 'e', key: 'envVar', value: 'ev', enabled: true });
    useEnvironmentStore
      .getState()
      .addVariable(env.id, { id: 'd', key: 'dup', value: 'fromEnv', enabled: true });
    useEnvironmentStore.getState().setActiveEnvironment(env.id);

    useGlobalsStore.getState().set('gVar', 'gv');
    useGlobalsStore.getState().set('dup', 'fromGlobal');

    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'C',
          items: [{ id: 'item-1', name: 'R', type: 'request', request: makeRequest() }],
          variables: [
            { id: 'cv', key: 'colVar', value: 'cv', enabled: true },
            { id: 'cd', key: 'dup', value: 'fromCollection', enabled: true },
          ],
        },
      ],
    });
    useRequestStore.getState().openTab(makeRequest(), { savedRequestId: 'item-1' });

    const map = buildActiveRequestVariableResolution().values;
    expect(map.envVar).toBe('ev');
    expect(map.gVar).toBe('gv');
    expect(map.colVar).toBe('cv');
    // Precedence: collection > env > global.
    expect(map.dup).toBe('fromCollection');
    // pm.environment's view: the environment only, no globals or collection values.
    expect(buildActiveRequestVariableResolution().environmentValues).toEqual({
      envVar: 'ev',
      dup: 'fromEnv',
    });
  });

  it('omits collection vars when the active tab has no savedRequestId', () => {
    useGlobalsStore.getState().set('gVar', 'gv');
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'C',
          items: [{ id: 'item-1', name: 'R', type: 'request', request: makeRequest() }],
          variables: [{ id: 'cv', key: 'colVar', value: 'cv', enabled: true }],
        },
      ],
    });
    // Ad-hoc tab (no savedRequestId) — not opened from the collection tree.
    useRequestStore.getState().openTab(makeRequest());

    const map = buildActiveRequestVariableResolution().values;
    expect(map.gVar).toBe('gv');
    expect('colVar' in map).toBe(false);
  });

  it('includes a selected environment chain and only ancestor folder variables', () => {
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'base',
          name: 'Base',
          variables: [{ id: 'base-v', key: 'shared', value: 'base', enabled: true }],
        },
        {
          id: 'sub',
          name: 'Prod',
          parentId: 'base',
          variables: [{ id: 'sub-v', key: 'shared', value: 'sub', enabled: true }],
        },
      ],
      activeEnvironmentId: 'base',
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'C',
          variables: [{ id: 'collection-v', key: 'shared', value: 'collection', enabled: true }],
          items: [
            {
              id: 'folder',
              name: 'Folder',
              type: 'folder',
              variables: [{ id: 'folder-v', key: 'shared', value: 'folder', enabled: true }],
              items: [{ id: 'item-1', name: 'R', type: 'request', request: makeRequest() }],
            },
          ],
        },
      ],
    });
    useRequestStore.getState().openTab(makeRequest(), { savedRequestId: 'item-1' });

    expect(buildActiveRequestVariableResolution().values).toMatchObject({ shared: 'folder' });
  });

  it('does not apply a collection-owned environment to a different collection', () => {
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'owned',
          name: 'Owned',
          collectionId: 'c1',
          variables: [{ id: 'owned-v', key: 'host', value: 'wrong-collection', enabled: true }],
        },
      ],
      activeEnvironmentId: 'owned',
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'c2',
          name: 'Other',
          items: [{ id: 'item-2', name: 'R', type: 'request', request: makeRequest() }],
        },
      ],
    });
    useRequestStore.getState().openTab(makeRequest(), { savedRequestId: 'item-2' });

    expect(buildActiveRequestVariableResolution().values).not.toHaveProperty('host');
  });

  it('keeps winning SecretRef variables opaque while a later plaintext scope clears them', () => {
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'base',
          name: 'Base',
          variables: [
            {
              id: 'secret',
              key: 'token',
              value: '',
              enabled: true,
              secretRef: { kind: 'inline', value: 'desktop-only' },
            },
            {
              id: 'disabled',
              key: 'disabled',
              value: '',
              enabled: false,
              secretRef: { kind: 'inline', value: 'ignored' },
            },
            { id: 'empty-key', key: '', value: 'ignored', enabled: true },
          ],
        },
        {
          id: 'sub',
          name: 'Sub',
          parentId: 'base',
          variables: [{ id: 'plain', key: 'token', value: 'sub', enabled: true }],
        },
      ],
      activeEnvironmentId: 'base',
    });

    expect(buildActiveRequestVariableResolution()).toEqual({
      values: {},
      environmentValues: {},
      secretVariables: { token: { kind: 'inline', value: 'desktop-only' } },
      secretNames: [],
      sendSecretNames: ['token'],
      collectionId: null,
      runtimeKey: expect.any(String),
    });

    useEnvironmentStore.getState().setActiveEnvironment('sub');

    expect(buildActiveRequestVariableResolution()).toEqual({
      values: { token: 'sub' },
      environmentValues: { token: 'sub' },
      secretVariables: {},
      secretNames: [],
      sendSecretNames: [],
      collectionId: null,
      runtimeKey: expect.any(String),
    });
  });

  it('reports secret-marked winners in secretNames, cleared by a later plaintext scope', () => {
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'env',
          name: 'E',
          variables: [
            { id: 's', key: 'token', value: 'tv', enabled: true, secret: true },
            { id: 'o', key: 'overridden', value: 'sv', enabled: true, secret: true },
          ],
        },
      ],
      activeEnvironmentId: 'env',
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'C',
          items: [{ id: 'item-1', name: 'R', type: 'request', request: makeRequest() }],
          variables: [{ id: 'cv', key: 'overridden', value: 'plain', enabled: true }],
        },
      ],
    });
    useRequestStore.getState().openTab(makeRequest(), { savedRequestId: 'item-1' });

    const { values, secretNames } = buildActiveRequestVariableResolution();
    expect(values.token).toBe('tv');
    expect(values.overridden).toBe('plain');
    expect(secretNames).toEqual(['token']);
  });

  it('a session response variable wins, only in the collection and environment it was set in', () => {
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'staging',
          name: 'Staging',
          variables: [{ id: 's', key: 'token', value: 'old', enabled: true, secret: true }],
        },
        { id: 'prod', name: 'Prod', variables: [] },
      ],
      activeEnvironmentId: 'staging',
    });
    useRequestStore.getState().openTab(makeRequest());
    const { runtimeKey } = buildActiveRequestVariableResolution();
    useRuntimeVariablesStore.setState({
      byScope: { [runtimeKey]: { token: 'from-response' } },
    });

    const staging = buildActiveRequestVariableResolution();
    expect(staging.values.token).toBe('from-response');
    // It replaces a secret, so it is masked and guarded like one.
    expect(staging.secretNames).toEqual(['token']);

    // A staging token must not be sent to production.
    useEnvironmentStore.setState({ activeEnvironmentId: 'prod' });
    expect(buildActiveRequestVariableResolution().values.token).toBeUndefined();

    useEnvironmentStore.setState({ activeEnvironmentId: 'staging' });
    useRuntimeVariablesStore.getState().clear(runtimeKey);
    expect(buildActiveRequestVariableResolution().values.token).toBe('old');
  });

  it('returns no ancestors for an empty folder subtree', () => {
    expect(
      findAncestorFolderVariables(
        [{ id: 'empty-folder', name: 'Empty', type: 'folder', items: undefined }],
        'missing-request'
      )
    ).toBeUndefined();
  });
});

describe('createActiveRequestTextResolver', () => {
  beforeEach(() => {
    useGlobalsStore.setState({ vars: {} });
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'base',
          name: 'Base',
          collectionId: 'c1',
          variables: [
            { id: 'b', key: 'host', value: 'base.example', enabled: true },
            { id: 's', key: 'token', value: 'shh', enabled: true, secret: true },
          ],
        },
        {
          id: 'sub',
          name: 'Sub',
          collectionId: 'c1',
          parentId: 'base',
          variables: [{ id: 'p', key: 'port', value: '443', enabled: true }],
        },
      ],
      activeEnvironmentId: 'sub',
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'C',
          items: [
            {
              id: 'folder',
              name: 'F',
              type: 'folder',
              variables: [{ id: 'f', key: 'svc', value: 'pkg.Svc', enabled: true }],
              items: [{ id: 'item-1', name: 'R', type: 'request', request: makeRequest() }],
            },
          ],
          variables: [
            { id: 'cv', key: 'path', value: '{{token}}', enabled: true },
            { id: 'cu', key: 'url', value: '{{host}}:{{port}}', enabled: true },
          ],
        },
      ],
    });
    useRequestStore.setState({
      tabs: [{ id: 't', request: makeRequest(), savedRequestId: 'item-1', isDirty: false }],
      activeTabId: 't',
    } as never);
  });

  it('resolves base env, sub env, collection and folder values like a unary send', () => {
    const resolve = createActiveRequestTextResolver('gRPC stream');
    expect(resolve('{{url}}/{{svc}}')).toBe('base.example:443/pkg.Svc');
  });

  it('refuses a secret reached through another variable', () => {
    const resolve = createActiveRequestTextResolver('gRPC stream');
    expect(() => resolve('{{path}}')).toThrowErrorMatchingInlineSnapshot(
      `[SecretVariableReferenceError: Variable "path" references secret variable "token" in gRPC stream. Secret variables can only be used where they are written.]`
    );
  });
});

describe('store-pass scope pinning', () => {
  beforeEach(() => {
    useGlobalsStore.setState({ vars: {} });
    // The active environment belongs to collection B only.
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'env-b',
          name: 'B',
          collectionId: 'col-b',
          variables: [{ id: 'v', key: 'bOnly', value: 'b-value', enabled: true }],
        },
      ],
      activeEnvironmentId: 'env-b',
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'col-a',
          name: 'A',
          items: [{ id: 'item-a', name: 'a', type: 'request', request: makeRequest() }],
        },
        {
          id: 'col-b',
          name: 'B',
          items: [{ id: 'item-b', name: 'b', type: 'request', request: makeRequest() }],
        },
      ],
    });
    useRequestStore.setState({
      tabs: [
        { id: 'tab-a', request: makeRequest(), savedRequestId: 'item-a', isDirty: false },
        { id: 'tab-b', request: makeRequest(), savedRequestId: 'item-b', isDirty: false },
      ],
      activeTabId: 'tab-a',
    } as never);
  });

  it('reports the collection the values were gathered for, by tab id or the active tab', () => {
    expect(buildActiveRequestVariableResolution().collectionId).toBe('col-a');
    expect(buildActiveRequestVariableResolution('tab-b').collectionId).toBe('col-b');
    expect(buildActiveRequestVariableResolution('tab-b').values).toEqual({ bOnly: 'b-value' });
  });

  it("keeps a resolver on its own collection after the user switches to another collection's tab", () => {
    const resolve = createActiveRequestTextResolver('gRPC stream');
    const storePass = collectionScopedResolver('col-a');
    useRequestStore.setState({ activeTabId: 'tab-b' });
    // Unscoped, the store pass now reads tab B's collection.
    expect(useEnvironmentStore.getState().resolveVariables('{{bOnly}}')).toBe('b-value');
    expect(storePass('{{bOnly}}')).toBe('{{bOnly}}');
    expect(resolve('{{bOnly}}')).toBe('{{bOnly}}');
  });
});
