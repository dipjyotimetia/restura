import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem, Environment } from '@/types';
import { formatExportWarningsToast, getCollectionExportWarnings } from '../exportWarnings';

/** #909: the per-format advisories `getCollectionExportWarnings` raises. */

const http = (name: string, extra: Record<string, unknown> = {}): CollectionItem => ({
  id: `i-${name}`,
  name,
  type: 'request',
  request: {
    id: `r-${name}`,
    name,
    type: 'http',
    method: 'GET',
    url: 'https://api.test',
    auth: { type: 'none' },
    ...extra,
  } as never,
});

const folder = (name: string, extra: Record<string, unknown> = {}): CollectionItem =>
  ({ id: `f-${name}`, name, type: 'folder', ...extra }) as never;

const variable = (key: string, value: string, extra: Record<string, unknown> = {}) =>
  ({ id: `v-${key}`, key, value, enabled: true, ...extra }) as never;

describe('getCollectionExportWarnings', () => {
  it('OpenCollection: warns when this collection environment holds a credential', () => {
    const collection: Collection = { id: 'c', name: 'C', items: [] };
    const env = (variables: unknown[] | undefined, collectionId = 'c'): Environment =>
      ({ id: `e-${collectionId}`, name: 'Dev', collectionId, variables }) as never;

    expect(
      getCollectionExportWarnings(collection, 'opencollection', [
        env([variable('password', 'example-password-value')]),
      ])
    ).toEqual(['Credentials in environment variables were not exported']);

    // Private, secret and secret-ref variables are already kept out by design;
    // other collections' environments and plain values raise nothing.
    expect(
      getCollectionExportWarnings(collection, 'opencollection', [
        env([
          variable('password', 'example-password-value', { private: true }),
          variable('apiKey', 'example-api-key-value', { secret: true }),
          variable('token', '', { secretRef: { id: 'ref-1' } }),
          variable('region', 'ap-southeast-2'),
        ]),
        env([variable('password', 'example-password-value')], 'other'),
        env(undefined),
      ])
    ).toEqual([]);
  });

  it('names folders that carry contracts, and Insomnia-only folder losses', () => {
    const collection: Collection = {
      id: 'c',
      name: 'C',
      items: [
        folder('Specs', { contractSpec: { format: 'openapi' }, items: [http('Get')] }),
        folder('Authed', { auth: { type: 'bearer' } }),
        folder('Scripted', { testScript: 'pm.test()' }),
      ],
    };
    expect(getCollectionExportWarnings(collection, 'insomnia')).toEqual([
      'Folder contract attachments are not exported: "Specs"',
      'Insomnia export omits folder auth and scripts: "Authed", "Scripted"',
    ]);
    expect(getCollectionExportWarnings(collection, 'opencollection')).toEqual([
      'Folder contract attachments are not exported: "Specs"',
    ]);
  });

  it('Insomnia: names requests whose auth or scripts are dropped', () => {
    const collection: Collection = {
      id: 'c',
      name: 'C',
      items: [
        http('Wsse', { auth: { type: 'wsse' } }),
        http('Digest', { auth: { type: 'digest' } }),
        http('Basic', { auth: { type: 'basic' } }),
        http('Pre', { preRequestScript: 'console.log(1)' }),
        http('Test', { preRequestScript: '', testScript: 'pm.test()' }),
      ],
    };
    expect(getCollectionExportWarnings(collection, 'insomnia')).toEqual([
      'Insomnia export omits WSSE auth (exported without authentication): "Wsse"',
      'Insomnia export omits request scripts: "Pre", "Test"',
    ]);
    expect(getCollectionExportWarnings(collection, 'opencollection')).toEqual([]);
  });

  it('collection-level contract, auth, variables and scripts', () => {
    const base: Collection = { id: 'c', name: 'C', items: [] };
    expect(
      getCollectionExportWarnings(
        { ...base, contractSpec: { format: 'openapi' } } as never,
        'insomnia'
      )
    ).toEqual(['Attached contract specs are not exported']);
    expect(
      getCollectionExportWarnings(
        { ...base, contractSpec: { format: 'openapi' } } as never,
        'opencollection'
      )
    ).toEqual([]);
    for (const extra of [
      { auth: { type: 'bearer' } },
      { variables: [variable('host', 'api.test')] },
      { preRequestScript: 'x' },
      { testScript: 'y' },
    ]) {
      expect(getCollectionExportWarnings({ ...base, ...extra } as never, 'insomnia')).toEqual([
        'Insomnia export omits collection auth, variables, and scripts',
      ]);
    }
    expect(getCollectionExportWarnings({ ...base, variables: [] }, 'insomnia')).toEqual([]);
  });
});

describe('formatExportWarningsToast', () => {
  it('says "1 more warning" in the singular', () => {
    const toast = formatExportWarningsToast(['a', 'b', 'c', 'd', 'e'], 'Insomnia export');
    expect(toast?.description).toMatch(/…and 1 more warning$/);
  });

  it('Insomnia: names requests whose response variables are left out', () => {
    const row = { id: '1', name: 'token', expression: 'res.body.t', scope: 'runtime' };
    const collection: Collection = {
      id: 'c',
      name: 'C',
      items: [
        http('Login', { responseVariables: [{ ...row, enabled: true }] }),
        http('Plain', { responseVariables: [] }),
      ],
    };
    const warnings = getCollectionExportWarnings(collection, 'insomnia').join('\n');
    expect(warnings).toContain('Insomnia export omits response variables');
    expect(warnings).toContain('Login');
    expect(warnings).not.toContain('Plain');
  });
});
