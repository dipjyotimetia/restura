import { describe, expect, it } from 'vitest';
import type { Collection } from '../types';
import { prepareCollectionForSync } from './prepare-collection';

/** ADR 0047 invariant 2: environments never travel; only collection variables do. */
describe('prepareCollectionForSync environments exclusion', () => {
  it('strips extra environments carried by the _oc passthrough', () => {
    const collection = {
      id: 'c1',
      name: 'Envs',
      items: [],
      variables: [{ key: 'base', value: 'https://api.test', enabled: true }],
      _oc: {
        opencollection: '1.0.0',
        info: { name: 'Envs' },
        config: {
          environments: [
            { name: 'default', variables: [{ name: 'base', value: 'https://api.test' }] },
            { name: 'production', variables: [{ name: 'prodHost', value: 'prod.internal' }] },
          ],
        },
      },
    } as unknown as Collection;
    const prepared = prepareCollectionForSync(collection);
    const root = prepared.files['opencollection.yml'] ?? '';
    expect(root).toContain('https://api.test');
    expect(root).not.toContain('production');
    expect(root).not.toContain('prod.internal');
    expect(prepared.bundled).not.toContain('prod.internal');
  });

  it('drops the environments block entirely when there are no collection variables', () => {
    const collection = {
      id: 'c2',
      name: 'NoVars',
      items: [],
      _oc: {
        opencollection: '1.0.0',
        info: { name: 'NoVars' },
        config: { environments: [{ name: 'staging', variables: [{ name: 'k', value: 'v' }] }] },
      },
    } as unknown as Collection;
    const prepared = prepareCollectionForSync(collection);
    expect(prepared.files['opencollection.yml']).not.toContain('staging');
    expect(prepared.bundled).not.toContain('environments');
  });
});
