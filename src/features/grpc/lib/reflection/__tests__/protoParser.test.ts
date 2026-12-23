import { create, toBinary } from '@bufbuild/protobuf';
import { FileDescriptorProtoSchema } from '@bufbuild/protobuf/wkt';
import { afterEach, describe, expect, it } from 'vitest';
import type { MessageSchema } from '@/types';
import {
  addToCache,
  bindSchemaToScope,
  cacheMessageTypes,
  clearReflectionCache,
  createSchemaScope,
  enumSchemaCache,
  fileDescriptorCache,
  getCachedEnumSchema,
  getCachedMessageSchema,
  lookupEnumSchema,
  lookupMessageSchema,
  messageSchemaCache,
  parseFileDescriptor,
  scopeOfSchema,
} from '../protoParser';
import type { FileDescriptorProto } from '../types';

afterEach(() => clearReflectionCache());

const schema = (fullName: string): MessageSchema => ({
  name: fullName.split('.').pop() ?? fullName,
  fullName,
  fields: [],
});

describe('addToCache', () => {
  it('evicts the oldest 10% (rounded up) when the cache is full', () => {
    const cache = new Map<string, number>();
    for (let i = 0; i < 10; i++) cache.set(`k${i}`, i);
    addToCache(cache, 'new', 99, 10);
    expect(cache.has('k0')).toBe(false);
    expect(cache.has('k1')).toBe(true);
    expect(cache.get('new')).toBe(99);
    expect(cache.size).toBe(10);
  });

  it('does not evict below the limit', () => {
    const cache = new Map<string, number>([['a', 1]]);
    addToCache(cache, 'b', 2, 10);
    expect([...cache.keys()]).toEqual(['a', 'b']);
  });
});

describe('schema scopes', () => {
  it('prefers the scope over the global cache and binds the schema to it', () => {
    const scope = createSchemaScope();
    const scoped = schema('pkg.Msg');
    const global = schema('pkg.Msg');
    scope.messages.set('pkg.Msg', scoped);
    messageSchemaCache.set('pkg.Msg', global);
    expect(lookupMessageSchema('pkg.Msg', scope)).toBe(scoped);
    expect(scopeOfSchema(scoped)).toBe(scope);
  });

  it('falls back to the global cache when the scope lacks the type', () => {
    const global = schema('pkg.Only');
    messageSchemaCache.set('pkg.Only', global);
    const scope = createSchemaScope();
    expect(lookupMessageSchema('pkg.Only', scope)).toBe(global);
    expect(scopeOfSchema(global)).toBe(scope);
  });

  it('returns undefined for an unknown type and does not bind without a scope', () => {
    expect(lookupMessageSchema('nope', undefined)).toBeUndefined();
    const s = schema('x.Y');
    bindSchemaToScope(s, undefined);
    expect(scopeOfSchema(s)).toBeUndefined();
  });

  it('looks enums up in scope first, then globally', () => {
    const scope = createSchemaScope();
    const e = { name: 'E', fullName: 'p.E', values: [] };
    scope.enums.set('p.E', e);
    expect(lookupEnumSchema('p.E', scope)).toBe(e);
    const g = { name: 'G', fullName: 'p.G', values: [] };
    enumSchemaCache.set('p.G', g);
    expect(lookupEnumSchema('p.G', scope)).toBe(g);
    expect(lookupEnumSchema('p.G', undefined)).toBe(g);
    expect(lookupEnumSchema('missing', undefined)).toBeUndefined();
  });
});

describe('cacheMessageTypes', () => {
  const fd: FileDescriptorProto = {
    name: 'a.proto',
    package: 'acme.v1',
    messageType: [
      {
        name: 'Outer',
        field: [
          { name: 'user_name', number: 1, type: 9, label: 1 },
          { name: 'tags', number: 2, type: 9, label: 3, jsonName: 'tagList' },
          { name: 'labels', number: 3, type: 11, label: 3, typeName: '.acme.v1.Outer.LabelsEntry' },
          { name: 'choice_a', number: 4, type: 5, label: 1, oneofIndex: 0 },
          { name: 'kind', number: 5, type: 14, label: 2, typeName: '.acme.v1.Outer.Kind' },
          { name: 'odd', number: 6, type: 99, label: 99 },
          { number: 7 },
        ],
        nestedType: [
          {
            name: 'LabelsEntry',
            options: { mapEntry: true },
            field: [
              { name: 'key', number: 1, type: 9, label: 1 },
              { name: 'value', number: 2, type: 5, label: 1 },
            ],
          },
          { name: 'Inner', field: [{ name: 'x', number: 1, type: 1, label: 1 }] },
          { options: { mapEntry: true } },
        ],
        enumType: [{ name: 'Kind', value: [{ name: 'KIND_A', number: 0 }, { number: 0 }] }],
      },
      {},
    ],
    enumType: [{ name: 'Top', value: [{ name: 'T0' }] }, {}],
  };

  it('registers messages, nested messages and enums in the global cache and the scope', () => {
    const scope = createSchemaScope();
    cacheMessageTypes(fd, scope);
    expect(getCachedMessageSchema('acme.v1.Outer')).toBeDefined();
    expect(getCachedMessageSchema('.acme.v1.Outer')).toBeDefined();
    expect(getCachedMessageSchema('acme.v1.Outer.Inner')?.fields[0]?.type).toBe('TYPE_DOUBLE');
    expect(getCachedEnumSchema('acme.v1.Outer.Kind')?.values).toEqual([
      { name: 'KIND_A', number: 0 },
      { name: '', number: 0 },
    ]);
    expect(getCachedEnumSchema('.acme.v1.Top')?.values).toEqual([{ name: 'T0', number: 0 }]);
    expect(scope.messages.has('acme.v1.Outer.Inner')).toBe(true);
    expect(scope.enums.has('acme.v1.Top')).toBe(true);
    expect(scope.enums.has('.acme.v1.Outer.Kind')).toBe(true);
    expect(scopeOfSchema(scope.messages.get('acme.v1.Outer')!)).toBe(scope);
  });

  it('derives json names, maps, labels and defaults for fields', () => {
    cacheMessageTypes(fd);
    const outer = getCachedMessageSchema('acme.v1.Outer')!;
    const byName = Object.fromEntries(outer.fields.map((f) => [f.name, f]));
    expect(byName.user_name?.jsonName).toBe('userName');
    expect(byName.tags?.jsonName).toBe('tagList');
    expect(byName.tags?.label).toBe('LABEL_REPEATED');
    expect(byName.kind?.label).toBe('LABEL_REQUIRED');
    expect(byName.labels?.mapKey?.type).toBe('TYPE_STRING');
    expect(byName.labels?.mapValue?.type).toBe('TYPE_INT32');
    expect(byName.choice_a?.oneofIndex).toBe(0);
    expect(byName.user_name?.oneofIndex).toBeUndefined();
    // Unknown type/label numbers fall back to string/optional.
    expect(byName.odd?.type).toBe('TYPE_STRING');
    expect(byName.odd?.label).toBe('LABEL_OPTIONAL');
    // Nameless field falls back to empty strings.
    expect(outer.fields.at(-1)?.name).toBe('');
    expect(outer.fields.at(-1)?.jsonName).toBe('');
  });

  it('leaves a repeated message field alone when its type is not a map entry', () => {
    cacheMessageTypes({
      package: 'p',
      messageType: [
        {
          name: 'M',
          field: [{ name: 'items', number: 1, type: 11, label: 3, typeName: '.p.Other' }],
          nestedType: [{ name: 'XEntry', options: { mapEntry: true }, field: [] }],
        },
      ],
    });
    const field = getCachedMessageSchema('p.M')?.fields[0];
    expect(field?.mapKey).toBeUndefined();
  });

  it('handles map entries without key/value fields and a message without fields', () => {
    cacheMessageTypes({
      messageType: [
        {
          name: 'N',
          field: [{ name: 'm', number: 1, type: 11, label: 3, typeName: 'N.MEntry' }],
          nestedType: [{ name: 'MEntry', options: { mapEntry: true }, field: [] }],
        },
        { name: 'Empty' },
      ],
    });
    expect(getCachedMessageSchema('N')?.fields[0]?.mapKey).toBeUndefined();
    expect(getCachedMessageSchema('Empty')?.fields).toEqual([]);
  });

  it('uses bare names when there is no package and tolerates an empty descriptor', () => {
    cacheMessageTypes({ messageType: [{ name: 'Bare' }], enumType: [{ name: 'BareEnum' }] });
    expect(getCachedMessageSchema('Bare')).toBeDefined();
    expect(getCachedEnumSchema('BareEnum')).toBeDefined();
    expect(() => cacheMessageTypes({})).not.toThrow();
  });
});

describe('parseFileDescriptor', () => {
  it('decodes a base64 FileDescriptorProto and caches it by file name', () => {
    const bytes = toBinary(
      FileDescriptorProtoSchema,
      create(FileDescriptorProtoSchema, { name: 'x.proto', package: 'x' })
    );
    const parsed = parseFileDescriptor(btoa(String.fromCharCode(...bytes)));
    expect(parsed.name).toBe('x.proto');
    expect(fileDescriptorCache.get('x.proto')).toBe(parsed);
  });

  it('does not cache a descriptor without a name', () => {
    const bytes = toBinary(FileDescriptorProtoSchema, create(FileDescriptorProtoSchema, {}));
    parseFileDescriptor(btoa(String.fromCharCode(...bytes)));
    expect(fileDescriptorCache.size).toBe(0);
  });
});

describe('JSON names the server left out', () => {
  it.each([
    ['user_name', 'userName'],
    ['line_2', 'line2'],
    ['a__b', 'aB'],
    ['trailing_', 'trailing'],
  ])('derives %s as protoc does', (name, jsonName) => {
    const file: FileDescriptorProto = {
      name: `${name}.proto`,
      package: 'j',
      messageType: [{ name: 'M', field: [{ name, number: 1, type: 9, label: 1 }] }],
    };
    cacheMessageTypes(file, createSchemaScope());
    expect(getCachedMessageSchema('j.M')?.fields[0]?.jsonName).toBe(jsonName);
  });
});
