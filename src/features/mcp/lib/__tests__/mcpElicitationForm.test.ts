import { describe, expect, it } from 'vitest';
import {
  buildElicitationContent,
  buildElicitationForm,
  isSensitiveElicitationField,
} from '../mcpElicitationForm';

const schema = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: 'Confirm', description: 'Proceed?' },
    tier: { type: 'string', enum: ['free', 'pro'], default: 'free' },
    count: { type: 'integer', default: 3 },
    tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
  },
  required: ['confirm'],
};

describe('buildElicitationForm', () => {
  it('maps the requested schema onto argument fields with defaults and choices', () => {
    const form = buildElicitationForm(schema);
    expect(form?.fields).toEqual([
      {
        name: 'confirm',
        type: 'boolean',
        required: true,
        isComplex: false,
        description: 'Confirm — Proceed?',
      },
      {
        name: 'tier',
        type: 'string',
        required: false,
        isComplex: false,
        enumValues: ['free', 'pro'],
      },
      { name: 'count', type: 'integer', required: false, isComplex: false },
      {
        name: 'tags',
        type: 'array',
        required: false,
        isComplex: true,
        description: 'One of: a, b',
      },
    ]);
    expect(form?.initialValues).toEqual({ tier: 'free', count: '3' });
  });

  it('leaves out a choice that is not text', () => {
    const form = buildElicitationForm({
      properties: {
        mixed: { type: 'string', enum: ['a', 5], enumNames: ['A', 'Five'] },
        none: { type: 'string', enum: [5] },
      },
    });
    expect(form?.fields[0]).toMatchObject({ enumValues: ['a'], enumLabels: ['A'] });
    expect(form?.fields[1]).not.toHaveProperty('enumValues');
  });

  it('offers single choices by name, from enumNames or titled oneOf', () => {
    const form = buildElicitationForm({
      properties: {
        size: { type: 'string', enum: ['s', 'l'], enumNames: ['Small', 'Large'] },
        plan: { type: 'string', oneOf: [{ const: 'a', title: 'Plan A' }, { const: 'b' }] },
      },
    });
    expect(form?.fields).toMatchObject([
      { enumValues: ['s', 'l'], enumLabels: ['Small', 'Large'] },
      { enumValues: ['a', 'b'], enumLabels: ['Plan A', 'b'] },
    ]);
  });

  it('returns null for an unusable schema', () => {
    expect(buildElicitationForm(undefined)).toBeNull();
    expect(buildElicitationForm({ properties: { a: 'x' } })).toBeNull();
  });
});

describe('buildElicitationContent', () => {
  const form = buildElicitationForm(schema);
  const fields = form?.fields ?? [];

  it('parses typed values and validates them against the schema', () => {
    expect(
      buildElicitationContent(schema, fields, {
        confirm: 'true',
        tier: 'pro',
        count: '4',
        tags: '["a"]',
      })
    ).toEqual({ ok: true, content: { confirm: true, tier: 'pro', count: 4, tags: ['a'] } });
  });

  it('reports parse errors ahead of schema errors and omits empty fields', () => {
    const result = buildElicitationContent(schema, fields, {
      confirm: 'maybe',
      tier: 'enterprise',
      count: '',
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        confirm: 'Enter true or false.',
        tier: 'Must be one of: free, pro.',
      },
    });
  });

  it('reports a parse error even when the remaining content is schema-valid', () => {
    expect(buildElicitationContent(schema, fields, { confirm: 'true', count: 'x' })).toEqual({
      ok: false,
      errors: { count: 'Enter a valid integer.' },
    });
  });
});

describe('buildElicitationForm edge cases', () => {
  it('defaults untyped properties to string and reads titled multi-select options', () => {
    expect(
      buildElicitationForm({
        properties: {
          free: {},
          pick: { type: 'array', items: { anyOf: [{ const: 'x', title: 'X' }] } },
          flag: { type: 'boolean', default: true },
        },
      })
    ).toEqual({
      fields: [
        { name: 'free', type: 'string', required: false, isComplex: false },
        {
          name: 'pick',
          type: 'array',
          required: false,
          isComplex: true,
          description: 'One of: x',
        },
        { name: 'flag', type: 'boolean', required: false, isComplex: false },
      ],
      initialValues: { flag: 'true' },
    });
  });
});

describe('isSensitiveElicitationField', () => {
  it.each([
    ['password', {}],
    ['apiKey', {}],
    ['api_key', {}],
    ['githubToken', {}],
    ['clientSecret', {}],
    ['code', { format: 'password' }],
    ['field', { title: 'Your passphrase' }],
  ])('flags %s', (name, prop) => expect(isSensitiveElicitationField(name, prop)).toBe(true));

  it.each(['email', 'environment', 'confirm'])('does not flag %s', (name) =>
    expect(isSensitiveElicitationField(name, {})).toBe(false)
  );
});
