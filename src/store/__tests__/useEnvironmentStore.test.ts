import { beforeEach, describe, expect, it } from 'vitest';
import type { KeyValue } from '@/types';
import { useCollectionStore } from '../useCollectionStore';
import { useEnvironmentStore } from '../useEnvironmentStore';
import { useGlobalsStore } from '../useGlobalsStore';
import { useRequestStore } from '../useRequestStore';

describe('useEnvironmentStore', () => {
  beforeEach(() => {
    useEnvironmentStore.setState({
      environments: [],
      activeEnvironmentId: null,
    });
    useGlobalsStore.setState({ vars: {} });
    localStorage.clear();
  });

  describe('rehydration', () => {
    it('drops persisted environments that fail the schema and keeps valid ones intact', () => {
      const merge = useEnvironmentStore.persist.getOptions().merge;
      if (!merge) throw new Error('expected a merge option');
      const valid = {
        id: 'ok',
        name: 'Prod',
        variables: [{ id: 'v', key: 'token', value: 't', enabled: true, secret: true }],
      };
      const merged = merge(
        {
          environments: [valid, { id: 'bad', variables: [{ key: 'port', value: 8080 }] }],
          activeEnvironmentId: 'ok',
        },
        useEnvironmentStore.getState()
      );
      expect(merged.environments).toEqual([valid]);
      expect(merged.activeEnvironmentId).toBe('ok');
      expect(typeof merged.addEnvironment).toBe('function');
    });
  });

  describe('initial state', () => {
    it('should start with empty environments', () => {
      const state = useEnvironmentStore.getState();
      expect(state.environments).toEqual([]);
      expect(state.activeEnvironmentId).toBeNull();
    });
  });

  describe('createNewEnvironment', () => {
    it('should create environment with given name', () => {
      const { createNewEnvironment } = useEnvironmentStore.getState();
      const env = createNewEnvironment('Production');

      expect(env.name).toBe('Production');
      expect(env.id).toBeDefined();
      expect(env.variables).toEqual([]);
    });
  });

  describe('resolveVariables order', () => {
    const activate = (vars: Array<[string, string, Partial<KeyValue>?]>) => {
      useEnvironmentStore.setState({
        activeEnvironmentId: 'env',
        environments: [
          {
            id: 'env',
            name: 'env',
            variables: vars.map(([key, value, extra], index) => ({
              id: String(index),
              key,
              value,
              enabled: true,
              ...extra,
            })),
          },
        ],
      });
      return (text: string) => useEnvironmentStore.getState().resolveVariables(text);
    };

    it('walks definition order deliberately: a value only reaches later variables', () => {
      expect(
        activate([
          ['apiKey', 'k'],
          ['next', '{{apiKey}}'],
        ])('{{next}}')
      ).toBe('{{apiKey}}');
      expect(
        activate([
          ['next', '{{apiKey}}'],
          ['apiKey', 'k'],
        ])('{{next}}')
      ).toBe('k');
    });

    it('ends a cycle when the walk ends', () => {
      expect(
        activate([
          ['a', '{{b}}'],
          ['b', '{{a}}'],
        ])('{{a}}')
      ).toBe('{{a}}');
      expect(
        activate([
          ['b', '{{a}}'],
          ['a', '{{b}}'],
        ])('{{a}}')
      ).toBe('{{b}}');
    });

    it('lets an env value reach globals, but a global value never reaches back into env', () => {
      useGlobalsStore.setState({ vars: { g: '{{host}}', host: 'global' } });
      expect(activate([['host', 'env']])('{{g}}')).toBe('global');
      expect(activate([['a', '{{host}}']])('{{a}}')).toBe('global');
      useGlobalsStore.setState({ vars: { g: '{{e}}' } });
      expect(activate([['e', 'env']])('{{g}}')).toBe('{{e}}');
    });

    it('skips disabled rows, and generates a dynamic in a value once', () => {
      expect(activate([['a', 'v', { enabled: false }]])('{{a}}')).toBe('{{a}}');
      expect(activate([['a', '{{$randomUUID}}']])('{{a}}')).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('returns text without a token untouched', () => {
      expect(activate([['a', 'v']])('plain')).toBe('plain');
    });
  });

  describe('environment hierarchy', () => {
    it('derives a base/sub chain from the active child and keeps selection atomic', () => {
      const store = useEnvironmentStore.getState();
      const base = store.createNewEnvironment('Shared');
      const child = store.createNewEnvironment('Production', {
        parentId: base.id,
        collectionId: 'c1',
      });
      store.addEnvironment({ ...base, collectionId: 'c1' });
      store.addEnvironment(child);

      store.setActiveEnvironment(child.id);

      expect(useEnvironmentStore.getState().getActiveEnvironmentChain()).toEqual([
        { ...base, collectionId: 'c1' },
        child,
      ]);
    });

    it('does not delete a base environment while it still owns sub-environments', () => {
      const store = useEnvironmentStore.getState();
      const base = store.createNewEnvironment('Shared');
      const child = store.createNewEnvironment('Dev', { parentId: base.id });
      store.addEnvironment(base);
      store.addEnvironment(child);

      expect(store.removeEnvironment(base.id)).toBe(false);
      expect(useEnvironmentStore.getState().environments).toHaveLength(2);
    });

    it('does not inherit from a missing or mismatched parent', () => {
      useEnvironmentStore.setState({
        environments: [
          { id: 'missing-parent', name: 'Missing parent', parentId: 'gone', variables: [] },
          { id: 'base', name: 'Base', collectionId: 'c1', variables: [] },
          {
            id: 'wrong-owner',
            name: 'Wrong owner',
            collectionId: 'c2',
            parentId: 'base',
            variables: [],
          },
        ],
        activeEnvironmentId: 'missing-parent',
      });
      expect(useEnvironmentStore.getState().getActiveEnvironmentChain()).toEqual([
        expect.objectContaining({ id: 'missing-parent' }),
      ]);

      useEnvironmentStore.getState().setActiveEnvironment('wrong-owner');
      expect(useEnvironmentStore.getState().getActiveEnvironmentChain()).toEqual([
        expect.objectContaining({ id: 'wrong-owner' }),
      ]);
    });

    it('keeps hierarchy mutations scoped to the targeted environment and variable', () => {
      const store = useEnvironmentStore.getState();
      const base = store.createNewEnvironment('Shared');
      const child = store.createNewEnvironment('Development', { parentId: base.id });
      store.addEnvironment(base);
      store.addEnvironment(child);
      store.addVariable(base.id, {
        id: 'base-url',
        key: 'BASE_URL',
        value: 'https://old.example',
        enabled: true,
      });
      store.addVariable(base.id, {
        id: 'untouched',
        key: 'UNCHANGED',
        value: 'stable',
        enabled: true,
      });

      store.updateEnvironment(base.id, { name: 'Shared defaults' });
      store.updateVariable(base.id, 'base-url', { value: 'https://new.example' });

      expect(useEnvironmentStore.getState().environments).toEqual([
        expect.objectContaining({
          id: base.id,
          name: 'Shared defaults',
          variables: [
            expect.objectContaining({ id: 'base-url', value: 'https://new.example' }),
            expect.objectContaining({ id: 'untouched', value: 'stable' }),
          ],
        }),
        child,
      ]);
    });
  });

  describe('persist migration', () => {
    it('normalizes legacy variables and safely accepts an empty persisted state', async () => {
      const migrate = useEnvironmentStore.persist.getOptions().migrate!;
      expect(await migrate(null, 2)).toBeNull();
      expect(
        await migrate(
          {
            environments: [
              {
                id: 'env',
                name: 'Env',
                variables: [{ id: 'v', key: 'x', value: '1', enabled: true }],
              },
            ],
          },
          2
        )
      ).toMatchObject({ environments: [{ id: 'env', variables: [{ key: 'x', value: '1' }] }] });
    });

    it('passes a malformed environment through so merge sets it aside instead of resetting the store', async () => {
      const { migrate, merge } = useEnvironmentStore.persist.getOptions();
      if (!migrate || !merge) throw new Error('expected migrate and merge options');
      const valid = {
        id: 'ok',
        name: 'Prod',
        variables: [{ id: 'v', key: 'x', value: '1', enabled: true }],
      };
      const migrated = await migrate(
        {
          environments: [
            valid,
            null,
            { id: 'no-vars', name: 'Broken' },
            { id: 'bad', variables: 'x' },
          ],
          activeEnvironmentId: 'ok',
        },
        2
      );
      const merged = merge(migrated, useEnvironmentStore.getState());
      expect(merged.environments).toEqual([valid]);
      expect(merged.activeEnvironmentId).toBe('ok');
    });
  });

  describe('addEnvironment', () => {
    it('should add environment to list', () => {
      const { createNewEnvironment, addEnvironment } = useEnvironmentStore.getState();
      const env = createNewEnvironment('Production');
      addEnvironment(env);

      const state = useEnvironmentStore.getState();
      expect(state.environments).toHaveLength(1);
      expect(state.environments[0]).toEqual(env);
    });

    it('should support multiple environments', () => {
      const { createNewEnvironment, addEnvironment } = useEnvironmentStore.getState();
      const prod = createNewEnvironment('Production');
      const staging = createNewEnvironment('Staging');

      addEnvironment(prod);
      addEnvironment(staging);

      const state = useEnvironmentStore.getState();
      expect(state.environments).toHaveLength(2);
    });
  });

  describe('updateEnvironment', () => {
    it('should update environment name', () => {
      const { createNewEnvironment, addEnvironment, updateEnvironment } =
        useEnvironmentStore.getState();
      const env = createNewEnvironment('Old Name');
      addEnvironment(env);

      updateEnvironment(env.id, { name: 'New Name' });

      const state = useEnvironmentStore.getState();
      expect(state.environments[0]?.name).toBe('New Name');
    });
  });

  describe('removeEnvironment', () => {
    it('should remove environment from list', () => {
      const { createNewEnvironment, addEnvironment, removeEnvironment } =
        useEnvironmentStore.getState();
      const env = createNewEnvironment('To Delete');
      addEnvironment(env);

      expect(removeEnvironment(env.id)).toBe(true);

      const state = useEnvironmentStore.getState();
      expect(state.environments).toHaveLength(0);
    });

    it('should clear activeEnvironmentId if deleted', () => {
      const { createNewEnvironment, addEnvironment, setActiveEnvironment, removeEnvironment } =
        useEnvironmentStore.getState();
      const env = createNewEnvironment('Active');
      addEnvironment(env);
      setActiveEnvironment(env.id);

      removeEnvironment(env.id);

      const state = useEnvironmentStore.getState();
      expect(state.activeEnvironmentId).toBeNull();
    });
  });

  describe('addVariable', () => {
    it('should add variable to environment', () => {
      const { createNewEnvironment, addEnvironment, addVariable } = useEnvironmentStore.getState();
      const env = createNewEnvironment('Test');
      addEnvironment(env);

      const variable = {
        id: 'var-1',
        key: 'API_URL',
        value: 'https://api.example.com',
        enabled: true,
      };
      addVariable(env.id, variable);

      const state = useEnvironmentStore.getState();
      expect(state.environments[0]?.variables).toHaveLength(1);
      expect(state.environments[0]?.variables[0]).toEqual(variable);
    });
  });

  describe('updateVariable', () => {
    it('should update variable in environment', () => {
      const { createNewEnvironment, addEnvironment, addVariable, updateVariable } =
        useEnvironmentStore.getState();
      const env = createNewEnvironment('Test');
      addEnvironment(env);

      const variable = {
        id: 'var-1',
        key: 'API_URL',
        value: 'https://old.com',
        enabled: true,
      };
      addVariable(env.id, variable);
      updateVariable(env.id, 'var-1', { value: 'https://new.com' });

      const state = useEnvironmentStore.getState();
      expect(state.environments[0]?.variables[0]?.value).toBe('https://new.com');
    });
  });

  describe('removeVariable', () => {
    it('should remove variable from environment', () => {
      const { createNewEnvironment, addEnvironment, addVariable, removeVariable } =
        useEnvironmentStore.getState();
      const env = createNewEnvironment('Test');
      addEnvironment(env);

      const variable = {
        id: 'var-1',
        key: 'API_URL',
        value: 'https://api.example.com',
        enabled: true,
      };
      addVariable(env.id, variable);
      removeVariable(env.id, 'var-1');

      const state = useEnvironmentStore.getState();
      expect(state.environments[0]?.variables).toHaveLength(0);
    });
  });

  describe('resolveVariables', () => {
    it('should replace variables with their values', () => {
      const {
        createNewEnvironment,
        addEnvironment,
        addVariable,
        setActiveEnvironment,
        resolveVariables,
      } = useEnvironmentStore.getState();
      const env = createNewEnvironment('Test');
      addEnvironment(env);

      addVariable(env.id, {
        id: 'var-1',
        key: 'baseUrl',
        value: 'https://api.example.com',
        enabled: true,
      });
      addVariable(env.id, {
        id: 'var-2',
        key: 'version',
        value: 'v1',
        enabled: true,
      });

      setActiveEnvironment(env.id);

      const resolved = resolveVariables('{{baseUrl}}/{{version}}/users');
      expect(resolved).toBe('https://api.example.com/v1/users');
    });

    it('should ignore disabled variables', () => {
      const {
        createNewEnvironment,
        addEnvironment,
        addVariable,
        setActiveEnvironment,
        resolveVariables,
      } = useEnvironmentStore.getState();
      const env = createNewEnvironment('Test');
      addEnvironment(env);

      addVariable(env.id, {
        id: 'var-1',
        key: 'baseUrl',
        value: 'https://api.example.com',
        enabled: false,
      });

      setActiveEnvironment(env.id);

      const resolved = resolveVariables('{{baseUrl}}/users');
      expect(resolved).toBe('{{baseUrl}}/users');
    });

    it('should return original text if no active environment', () => {
      const { resolveVariables } = useEnvironmentStore.getState();
      const text = '{{baseUrl}}/users';
      expect(resolveVariables(text)).toBe(text);
    });

    it('resolves a key containing regex metacharacters without crashing', () => {
      // Pre-fix the key was interpolated raw into `new RegExp()`, so a key like
      // `id(x)` threw SyntaxError and crashed the send.
      const {
        createNewEnvironment,
        addEnvironment,
        addVariable,
        setActiveEnvironment,
        resolveVariables,
      } = useEnvironmentStore.getState();
      const env = createNewEnvironment('Test');
      addEnvironment(env);
      addVariable(env.id, { id: 'var-1', key: 'a.b*c+[d]', value: 'ok', enabled: true });
      setActiveEnvironment(env.id);

      expect(resolveVariables('x/{{a.b*c+[d]}}')).toBe('x/ok');
    });

    it('resolves workspace globals when there is no active environment', () => {
      useGlobalsStore.getState().set('gVar', 'gValue');
      const { resolveVariables } = useEnvironmentStore.getState();
      expect(resolveVariables('{{gVar}}/x')).toBe('gValue/x');
    });

    it('resolves globals alongside active-environment variables', () => {
      const { createNewEnvironment, addEnvironment, addVariable, setActiveEnvironment } =
        useEnvironmentStore.getState();
      const env = createNewEnvironment('Test');
      addEnvironment(env);
      addVariable(env.id, { id: 'v1', key: 'baseUrl', value: 'https://e', enabled: true });
      setActiveEnvironment(env.id);
      useGlobalsStore.getState().set('gToken', 'gt');

      const { resolveVariables } = useEnvironmentStore.getState();
      expect(resolveVariables('{{baseUrl}}/{{gToken}}')).toBe('https://e/gt');
    });

    it('lets an environment variable win over a global of the same name', () => {
      const { createNewEnvironment, addEnvironment, addVariable, setActiveEnvironment } =
        useEnvironmentStore.getState();
      const env = createNewEnvironment('Test');
      addEnvironment(env);
      addVariable(env.id, { id: 'v1', key: 'dup', value: 'fromEnv', enabled: true });
      setActiveEnvironment(env.id);
      useGlobalsStore.getState().set('dup', 'fromGlobal');

      const { resolveVariables } = useEnvironmentStore.getState();
      expect(resolveVariables('{{dup}}')).toBe('fromEnv');
    });
  });

  describe('getActiveEnvironment', () => {
    it('should return null if no active environment', () => {
      const { getActiveEnvironment } = useEnvironmentStore.getState();
      expect(getActiveEnvironment()).toBeNull();
    });

    it('should return active environment', () => {
      const { createNewEnvironment, addEnvironment, setActiveEnvironment, getActiveEnvironment } =
        useEnvironmentStore.getState();
      const env = createNewEnvironment('Active');
      addEnvironment(env);
      setActiveEnvironment(env.id);

      const active = getActiveEnvironment();
      expect(active).toEqual(env);
    });

    it('should return null if active environment id does not exist', () => {
      const { setActiveEnvironment, getActiveEnvironment } = useEnvironmentStore.getState();
      setActiveEnvironment('non-existent');

      expect(getActiveEnvironment()).toBeNull();
    });
  });

  describe('resolveVariables scoping', () => {
    const v = (key: string, value: string) => ({ id: key, key, value, enabled: true });

    beforeEach(() => {
      useEnvironmentStore.setState({
        environments: [
          {
            id: 'base',
            name: 'Base',
            collectionId: 'col-a',
            variables: [v('host', 'base-host'), v('baseOnly', 'from-base')],
          },
          {
            id: 'sub',
            name: 'Sub',
            collectionId: 'col-a',
            parentId: 'base',
            variables: [v('host', 'sub-host')],
          },
        ],
        activeEnvironmentId: 'sub',
      });
      useCollectionStore.setState({
        collections: [
          { id: 'col-a', name: 'A', items: [{ id: 'req-a', name: 'a', type: 'request' }] },
          { id: 'col-b', name: 'B', items: [{ id: 'req-b', name: 'b', type: 'request' }] },
        ],
      });
    });

    it('reads the base environment under the active sub-environment', () => {
      const { resolveVariables } = useEnvironmentStore.getState();
      expect(resolveVariables('{{host}} {{baseOnly}}', { collectionId: 'col-a' })).toBe(
        'sub-host from-base'
      );
    });

    it('does not answer from a collection-scoped environment outside its collection', () => {
      const { resolveVariables } = useEnvironmentStore.getState();
      expect(resolveVariables('{{host}} {{baseOnly}}', { collectionId: 'col-b' })).toBe(
        '{{host}} {{baseOnly}}'
      );
      expect(resolveVariables('{{host}}', { collectionId: null })).toBe('{{host}}');
    });

    it('scopes by the active tab collection when no collection is given', () => {
      const tab = (savedRequestId?: string) => ({
        tabs: [
          {
            id: 't',
            request: { id: 'r' },
            isDirty: false,
            ...(savedRequestId ? { savedRequestId } : {}),
          },
        ],
        activeTabId: 't',
      });
      const { resolveVariables } = useEnvironmentStore.getState();
      useRequestStore.setState(tab('req-b') as never);
      expect(resolveVariables('{{host}}')).toBe('{{host}}');
      useRequestStore.setState(tab('req-a') as never);
      expect(resolveVariables('{{host}}')).toBe('sub-host');
      useRequestStore.setState(tab() as never);
      expect(resolveVariables('{{host}}')).toBe('{{host}}');
    });
  });
});
