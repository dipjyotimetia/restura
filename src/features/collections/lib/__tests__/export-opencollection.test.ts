import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import type { Environment, KeyValue } from '@/types';
import { exportToOpenCollection } from '../exporters';
import { importOpenCollection } from '../importers/opencollection';

const FIXTURES = 'tests/fixtures/opencollection';

describe('exportToOpenCollection', () => {
  it('roundtrips simple-http via importer → exporter → importer', () => {
    const raw = readFileSync(`${FIXTURES}/simple-http.yaml`, 'utf8');
    const original = importOpenCollection(load(raw));
    const yamlOut = exportToOpenCollection(original.collection);
    expect(yamlOut).toContain('opencollection');
    expect(yamlOut).toContain('Simple HTTP Demo');
    const reimported = importOpenCollection(load(yamlOut));
    expect(reimported.collection.items.map((i) => i.name)).toEqual(
      original.collection.items.map((i) => i.name)
    );
  });

  it('preserves SSE extensions in exported YAML', () => {
    const raw = readFileSync(`${FIXTURES}/multi-protocol.yaml`, 'utf8');
    const original = importOpenCollection(load(raw));
    const yamlOut = exportToOpenCollection(original.collection);
    expect(yamlOut).toContain('x-restura-sse');
  });

  it('roundtrips collection-owned environment hierarchy without private values', () => {
    const collection = {
      id: 'collection-1',
      name: 'Hierarchy',
      items: [],
      variables: [
        {
          id: 'collection-private',
          key: 'COLLECTION_SECRET',
          value: 'nope',
          enabled: true,
          private: true,
        },
      ],
    };
    const yamlOut = exportToOpenCollection(collection, [
      {
        id: 'base',
        name: 'Base',
        collectionId: 'collection-1',
        variables: [{ id: 'base-var', key: 'HOST', value: 'https://api.example', enabled: true }],
      },
      {
        id: 'child',
        name: 'Child',
        collectionId: 'collection-1',
        parentId: 'base',
        variables: [
          { id: 'child-private', key: 'TOKEN', value: 'nope', enabled: true, private: true },
        ],
      },
    ]);
    expect(yamlOut).toContain('extends: "Base"');
    expect(yamlOut).not.toContain('nope');
    const imported = importOpenCollection(load(yamlOut));
    const environments = imported.environments ?? [];
    const base = environments.find((environment) => environment.name === 'Base');
    const child = environments.find((environment) => environment.name === 'Child');
    expect(child).toMatchObject({ parentId: base?.id });
    expect(child?.variables).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'TOKEN', private: true, value: '' })])
    );
  });

  const owned = (variables: KeyValue[]): Environment => ({
    id: 'env-1',
    name: 'staging',
    collectionId: 'collection-1',
    variables,
  });
  const reimportVariables = (variables: KeyValue[]) => {
    const yaml = exportToOpenCollection({ id: 'collection-1', name: 'C', items: [] }, [
      owned(variables),
    ]);
    return importOpenCollection(load(yaml)).environments?.[0]?.variables;
  };

  it('keeps a disabled environment variable off, with its description', () => {
    expect(
      reimportVariables([
        { id: 'v', key: 'host', value: 'a.test', enabled: false, description: 'Old host' },
        { id: 's', key: 'apiToken', value: 'x', enabled: false, secret: true, description: 'Mine' },
      ])
    ).toMatchObject([
      { key: 'host', value: 'a.test', enabled: false, description: 'Old host' },
      { key: 'apiToken', value: '', enabled: false, secret: true, description: 'Mine' },
    ]);
  });

  it('marks a variable whose value was blanked as secret, so its value is asked for', () => {
    expect(
      reimportVariables([
        { id: 'p', key: 'password', value: 'hunter2', enabled: true },
        { id: 'r', key: 'token', value: '{{other}}', enabled: true },
        { id: 'e', key: 'secret', value: '', enabled: true },
      ])
    ).toMatchObject([
      { key: 'password', value: '', secret: true },
      { key: 'token', value: '{{other}}' },
      { key: 'secret', value: '' },
    ]);
  });

  it('does not change the document that the collection keeps', () => {
    const { collection } = importOpenCollection(
      load('opencollection: "1.0.0"\ninfo: { name: C }\nitems: []\n')
    );
    const before = structuredClone(collection);
    exportToOpenCollection(collection, [
      {
        ...owned([{ id: 'p', key: 'mine', value: 'x', enabled: true, private: true } as KeyValue]),
        collectionId: collection.id,
      },
    ]);
    expect(collection).toEqual(before);
  });
});
