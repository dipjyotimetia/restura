import { describe, expect, it } from 'vitest';
import type { McpJsonSchema } from '@/types';
import { resolveMcpSchema } from '../mcpSchemaRefs';
import { generateMcpTemplate } from '../mcpSchemaTemplate';

const root = {
  type: 'object',
  $defs: {
    Guest: {
      type: 'object',
      description: 'A guest',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
    Room: { type: 'string', enum: ['single', 'double'] },
    'a/b~c': { type: 'integer' },
    Loop: { $ref: '#/$defs/Loop2' },
    Loop2: { $ref: '#/$defs/Loop' },
    Tree: {
      type: 'object',
      properties: { child: { $ref: '#/$defs/Tree' } },
      required: ['child'],
    },
  },
  definitions: { Old: { type: 'boolean' } },
} as McpJsonSchema;
const resolve = (schema: McpJsonSchema) => resolveMcpSchema(schema, root);

describe('resolveMcpSchema', () => {
  it('follows local refs, escaped names and definitions included', () => {
    expect(resolve({ $ref: '#/$defs/Room' }).enum).toEqual(['single', 'double']);
    expect(resolve({ $ref: '#/$defs/a~1b~0c' }).type).toBe('integer');
    expect(resolve({ $ref: '#/definitions/Old' }).type).toBe('boolean');
    expect(resolve({ $ref: '#' }).$defs).toBe(root.$defs);
  });

  it('unwraps Optional[X] and single allOf, keeping the outer description and default', () => {
    expect(resolve({ anyOf: [{ type: 'string' }, { type: 'null' }], default: null })).toEqual({
      type: 'string',
      default: null,
    });
    expect(
      resolve({ anyOf: [{ $ref: '#/$defs/Guest' }, { type: 'null' }], description: 'Who' })
    ).toMatchObject({ type: 'object', description: 'Who' });
    expect(
      resolve({ anyOf: [{ type: ['null'] }, { enum: [null] }, { type: ['string', 'null'] }] })
    ).toEqual({ type: ['string', 'null'] });
    expect(resolve({ allOf: [{ $ref: '#/$defs/Room' }] }).type).toBe('string');
  });

  it('leaves real unions, cycles and remote refs as they are', () => {
    const union = { anyOf: [{ type: 'string' }, { type: 'integer' }, { type: 'null' }] };
    expect(resolve(union)).toEqual(union);
    expect(resolve({ $ref: '#/$defs/Loop' })).toHaveProperty('$ref');
    expect(resolve({ $ref: 'https://x.example/s.json' })).toHaveProperty('$ref');
    for (const ref of ['Missing', '%zz', 'Room/type', 'Room/enum', 'Room/enum/0/x']) {
      expect(resolve({ $ref: `#/$defs/${ref}` })).toHaveProperty('$ref');
    }
  });

  it('gives a template for referenced and recursive models', () => {
    expect(
      generateMcpTemplate({
        ...root,
        properties: { guest: { $ref: '#/$defs/Guest' }, tree: { $ref: '#/$defs/Tree' } },
        required: ['guest', 'tree'],
      })
    ).toMatchObject({ guest: { name: '' }, tree: { child: { child: {} } } });
  });
});
