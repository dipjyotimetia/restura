import { beforeEach, describe, expect, it } from 'vitest';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import type { Collection, Environment } from '@/types';
import { resolveRunVariables } from '../runVariables';

const collection: Collection = { id: 'c', name: 'C', items: [] };

function env(id: string, variables: Environment['variables'], parentId?: string): Environment {
  return { id, name: id, variables, ...(parentId ? { parentId } : {}) } as Environment;
}

beforeEach(() => {
  useGlobalsStore.setState({ vars: {} });
});

describe('resolveRunVariables environmentVars', () => {
  // `pm.environment.get` must read the same map as an interactive send
  // (activeRequestScopes): a SecretRef-backed row has no plaintext there.
  it('excludes SecretRef-backed rows, as the interactive send does', () => {
    useEnvironmentStore.setState({
      environments: [
        env('base', [
          {
            id: '1',
            key: 'apiKey',
            value: '',
            enabled: true,
            secretRef: { kind: 'handle', id: 'h1', label: 'k' } as never,
          },
          { id: '2', key: 'host', value: 'base.example', enabled: true },
          { id: '3', key: 'token', value: 'plain', enabled: true },
        ]),
        env(
          'sub',
          [
            {
              id: '4',
              key: 'token',
              value: '',
              enabled: true,
              secretRef: { kind: 'handle', id: 'h2', label: 't' } as never,
            },
            { id: '5', key: 'host', value: 'sub.example', enabled: true },
          ],
          'base'
        ),
      ],
    } as never);
    const vars = resolveRunVariables('sub', collection);
    expect(vars.environmentVars).toEqual({ host: 'sub.example' });
    expect(vars.secretNames.sort()).toEqual(['apiKey', 'token']);
  });

  it('a later plaintext row replaces an earlier SecretRef row', () => {
    useEnvironmentStore.setState({
      environments: [
        env('base', [
          {
            id: '1',
            key: 'token',
            value: '',
            enabled: true,
            secretRef: { kind: 'handle', id: 'h1', label: 'k' } as never,
          },
        ]),
        env('sub', [{ id: '2', key: 'token', value: 'override', enabled: true }], 'base'),
      ],
    } as never);
    expect(resolveRunVariables('sub', collection).environmentVars).toEqual({ token: 'override' });
  });
});
