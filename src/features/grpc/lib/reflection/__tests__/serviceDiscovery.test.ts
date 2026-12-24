import { afterEach, describe, expect, it } from 'vitest';
import type {
  FieldSchema,
  FieldType,
  MessageSchema,
  ReflectionMethodInfo,
  ReflectionServiceInfo,
} from '@/types';
import {
  clearReflectionCache,
  createSchemaScope,
  enumSchemaCache,
  messageSchemaCache,
} from '../protoParser';
import {
  buildServiceInfo,
  formatMessageSchemaForDisplay,
  generateProtoFromReflection,
  generateRequestTemplate,
  getFieldTypeDescription,
  getMessageSchema,
  validateRequestAgainstSchema,
} from '../serviceDiscovery';

afterEach(() => clearReflectionCache());

const field = (over: Partial<FieldSchema> & { name: string }): FieldSchema => ({
  jsonName: over.name,
  number: 1,
  type: 'TYPE_STRING',
  label: 'LABEL_OPTIONAL',
  ...over,
});

const msg = (fullName: string, fields: FieldSchema[]): MessageSchema => ({
  name: fullName.split('.').pop() ?? fullName,
  fullName,
  fields,
});

const ALL_TYPES: FieldType[] = [
  'TYPE_DOUBLE',
  'TYPE_FLOAT',
  'TYPE_INT64',
  'TYPE_UINT64',
  'TYPE_INT32',
  'TYPE_FIXED64',
  'TYPE_FIXED32',
  'TYPE_BOOL',
  'TYPE_STRING',
  'TYPE_GROUP',
  'TYPE_MESSAGE',
  'TYPE_BYTES',
  'TYPE_UINT32',
  'TYPE_ENUM',
  'TYPE_SFIXED32',
  'TYPE_SFIXED64',
  'TYPE_SINT32',
  'TYPE_SINT64',
];

describe('buildServiceInfo', () => {
  it('qualifies names with the package and resolves method schemas (falling back to stubs)', () => {
    const scope = createSchemaScope();
    scope.messages.set('p.Req', msg('p.Req', [field({ name: 'a' })]));
    const info = buildServiceInfo(
      {
        name: 'Svc',
        method: [
          { name: 'Do', inputType: 'p.Req', outputType: 'p.Missing', serverStreaming: true },
          {},
        ],
      },
      'p',
      scope
    );
    expect(info.fullName).toBe('p.Svc');
    expect(info.methods[0]).toMatchObject({
      fullName: 'p.Svc/Do',
      clientStreaming: false,
      serverStreaming: true,
    });
    expect(info.methods[0]?.inputMessageSchema?.fields).toHaveLength(1);
    expect(info.methods[0]?.outputMessageSchema).toMatchObject({ name: 'Missing', fields: [] });
    expect(info.methods[1]).toMatchObject({ name: '', inputType: '', outputType: '' });
  });

  it('uses the bare service name without a package and tolerates no methods or name', () => {
    expect(buildServiceInfo({ name: 'S' }, '')).toEqual({ name: 'S', fullName: 'S', methods: [] });
    expect(buildServiceInfo({}, '')).toEqual({ name: '', fullName: '', methods: [] });
  });

  it('getMessageSchema stubs an unknown type with an empty short name safely', () => {
    expect(getMessageSchema('a.b.C').name).toBe('C');
    expect(getMessageSchema('').name).toBe('');
  });
});

describe('generateRequestTemplate seeds', () => {
  const seed = (type: FieldType, extra: Partial<FieldSchema> = {}) => {
    const out = JSON.parse(
      generateRequestTemplate(msg('t.M', [field({ name: 'f', type, ...extra })]))
    ) as { f: unknown };
    return out.f;
  };

  it('seeds every scalar type', () => {
    expect(seed('TYPE_DOUBLE')).toBe(0);
    expect(seed('TYPE_FLOAT')).toBe(0);
    for (const t of [
      'TYPE_INT64',
      'TYPE_UINT64',
      'TYPE_FIXED64',
      'TYPE_SFIXED64',
      'TYPE_SINT64',
    ] as const)
      expect(seed(t)).toBe('0');
    for (const t of [
      'TYPE_INT32',
      'TYPE_FIXED32',
      'TYPE_UINT32',
      'TYPE_SFIXED32',
      'TYPE_SINT32',
    ] as const)
      expect(seed(t)).toBe(0);
    expect(seed('TYPE_BOOL')).toBe(false);
    expect(seed('TYPE_STRING')).toBe('<f>');
    expect(seed('TYPE_BYTES')).toBe('');
    expect(seed('TYPE_GROUP')).toEqual({});
    expect(seed('TYPE_ENUM')).toBe(0);
    expect(seed('NOPE' as FieldType)).toBeNull();
  });

  it('seeds an enum with its first value, or 0 when the enum has none', () => {
    enumSchemaCache.set('t.E', {
      name: 'E',
      fullName: 't.E',
      values: [{ name: 'FIRST', number: 0 }],
    });
    enumSchemaCache.set('t.Empty', { name: 'Empty', fullName: 't.Empty', values: [] });
    expect(seed('TYPE_ENUM', { typeName: 't.E' })).toBe('FIRST');
    expect(seed('TYPE_ENUM', { typeName: 't.Empty' })).toBe(0);
  });

  it('seeds well-known types by their JSON mapping', () => {
    const wkt = (n: string) => seed('TYPE_MESSAGE', { typeName: `.google.protobuf.${n}` });
    expect(typeof wkt('Timestamp')).toBe('string');
    expect(wkt('Duration')).toBe('0s');
    expect(wkt('Any')).toEqual({});
    expect(wkt('Value')).toBeNull();
    expect(wkt('Struct')).toEqual({});
    expect(wkt('ListValue')).toEqual([]);
    expect(wkt('Empty')).toEqual({});
    expect(wkt('StringValue')).toBe('<f>');
    expect(wkt('BoolValue')).toBe(false);
    for (const n of ['Int32Value', 'UInt32Value', 'FloatValue', 'DoubleValue'])
      expect(wkt(n)).toBe(0);
    expect(wkt('Int64Value')).toBe('0');
    expect(wkt('UInt64Value')).toBe('0');
    expect(wkt('BytesValue')).toBe('');
    expect(wkt('FieldMask')).toBe('');
  });

  it('does not treat a user type sharing a WKT short name as a WKT', () => {
    messageSchemaCache.set('acme.v1.Duration', msg('acme.v1.Duration', [field({ name: 'secs' })]));
    expect(seed('TYPE_MESSAGE', { typeName: 'acme.v1.Duration' })).toEqual({ secs: '<secs>' });
  });

  it('returns {} for an unresolvable or typeless message field', () => {
    expect(seed('TYPE_MESSAGE', { typeName: 'unknown.Type' })).toEqual({});
    expect(seed('TYPE_MESSAGE')).toEqual({});
  });

  it('wraps repeated fields in an array but not maps, and seeds the first oneof member only', () => {
    const out = JSON.parse(
      generateRequestTemplate(
        msg('t.M', [
          field({ name: 'xs', label: 'LABEL_REPEATED', type: 'TYPE_INT32' }),
          field({
            name: 'm',
            label: 'LABEL_REPEATED',
            type: 'TYPE_MESSAGE',
            mapKey: field({ name: 'key', type: 'TYPE_STRING' }),
            mapValue: field({ name: 'value', type: 'TYPE_INT32' }),
          }),
          field({ name: 'a', type: 'TYPE_INT32', oneofIndex: 0 }),
          field({ name: 'b', type: 'TYPE_INT32', oneofIndex: 0 }),
        ])
      )
    );
    expect(out).toEqual({ xs: [0], m: { '<key>': 0 }, a: 0 });
  });

  it('stops at self-references and at max depth', () => {
    const self = msg('t.Self', []);
    self.fields.push(field({ name: 'child', type: 'TYPE_MESSAGE', typeName: 't.Self' }));
    messageSchemaCache.set('t.Self', self);
    expect(JSON.parse(generateRequestTemplate(self))).toEqual({ child: {} });
    expect(JSON.parse(generateRequestTemplate(self, 0))).toEqual({});
  });
});

describe('getFieldTypeDescription', () => {
  it('describes every type distinctly and falls back for unknown', () => {
    const all = ALL_TYPES.map(getFieldTypeDescription);
    expect(new Set(all).size).toBe(ALL_TYPES.length);
    expect(getFieldTypeDescription('NOPE' as FieldType)).toBe('unknown type');
  });
});

describe('validateRequestAgainstSchema', () => {
  const schema = msg('t.V', [
    field({ name: 'req', label: 'LABEL_REQUIRED', type: 'TYPE_STRING' }),
    field({ name: 'num', type: 'TYPE_INT32' }),
    field({ name: 'flag', type: 'TYPE_BOOL' }),
    field({ name: 'en', type: 'TYPE_ENUM' }),
    field({ name: 'sub', type: 'TYPE_MESSAGE' }),
    field({ name: 'bytes', type: 'TYPE_BYTES' }),
    field({ name: 'list', label: 'LABEL_REPEATED', type: 'TYPE_STRING' }),
    field({
      name: 'map',
      label: 'LABEL_REPEATED',
      type: 'TYPE_MESSAGE',
      mapKey: field({ name: 'key' }),
      mapValue: field({ name: 'value', type: 'TYPE_INT32' }),
    }),
  ]);

  it('rejects non-objects', () => {
    expect(validateRequestAgainstSchema(null, schema).errors).toEqual([
      'Message must be an object',
    ]);
    expect(validateRequestAgainstSchema('x', schema).valid).toBe(false);
  });

  it('accepts a fully valid message', () => {
    expect(
      validateRequestAgainstSchema(
        {
          req: 'a',
          num: '5',
          flag: true,
          en: 1,
          sub: {},
          bytes: 'AA==',
          list: ['a'],
          map: { k: 1 },
        },
        schema
      )
    ).toEqual({ valid: true, errors: [] });
  });

  it('reports unknown and missing required fields', () => {
    const result = validateRequestAgainstSchema({ extra: 1 }, schema);
    expect(result.errors).toEqual(['Unknown field: extra', 'Missing required field: req']);
  });

  it('reports a type error per field kind', () => {
    const { errors } = validateRequestAgainstSchema(
      { req: 1, num: true, flag: 'y', en: {}, sub: 'x', bytes: 3, list: 'a', map: [] },
      schema
    );
    expect(errors).toEqual([
      'Field req: expected string',
      'Field num: expected number',
      'Field flag: expected boolean',
      'Field en: expected string or number',
      'Field sub: expected object',
      'Field bytes: expected string',
      'Field list: expected array',
      'Field map: expected object',
    ]);
  });

  it('pinpoints a bad array item and a bad map value', () => {
    const { errors } = validateRequestAgainstSchema(
      { req: 'a', list: ['ok', 2], map: { good: 1, bad: true } },
      schema
    );
    expect(errors).toContain('Field list: item 1: expected string');
    expect(errors).toContain('Field map: key "bad": expected number');
  });

  it('takes null as "unset", except in a list or a required field', () => {
    const unset = { num: null, en: null, sub: null, list: null, map: null };
    expect(validateRequestAgainstSchema({ req: 'a', ...unset }, schema).errors).toEqual([]);
    expect(validateRequestAgainstSchema({ req: null, list: [null] }, schema).errors).toEqual([
      'Missing required field: req',
      'Field list: item 0: expected string',
    ]);
  });

  it('accepts the original proto field name and still checks its value', () => {
    const delay = msg('t.D', [
      field({ name: 'delay_ms', jsonName: 'delayMs', type: 'TYPE_INT32' }),
    ]);
    expect(validateRequestAgainstSchema({ delay_ms: 5 }, delay).valid).toBe(true);
    expect(validateRequestAgainstSchema({ delayMs: 5 }, delay).valid).toBe(true);
    expect(validateRequestAgainstSchema({ delay_ms: true }, delay).errors).toHaveLength(1);
  });

  it('does not type-check a value that is still a {{variable}}', () => {
    expect(
      validateRequestAgainstSchema({ req: 'a', flag: '{{on}}', sub: '{{sub}}' }, schema).errors
    ).toEqual([]);
  });

  it.each([
    ['Timestamp', '2026-01-01T00:00:00Z', 1, 'expected string'],
    ['Duration', '3s', 3, 'expected string'],
    ['FieldMask', 'a,b', ['a'], 'expected string'],
    ['StringValue', 'x', { value: 'x' }, 'expected string'],
    ['BytesValue', 'AQI=', 1, 'expected string'],
    ['BoolValue', false, 'false', 'expected boolean'],
    ['DoubleValue', 1.5, true, 'expected number'],
    ['FloatValue', '1.5', {}, 'expected number'],
    ['Int32Value', 1, [], 'expected number'],
    ['UInt32Value', 1, [1], 'expected number'],
    ['Int64Value', '9007199254740993', { value: 1 }, 'expected number'],
    ['UInt64Value', 1, false, 'expected number'],
    ['ListValue', [1], { values: [] }, 'expected array'],
    ['Struct', { a: 1 }, 'a', 'expected object'],
  ])('takes a google.protobuf.%s as %j, not as %j', (type, good, bad, problem) => {
    const schema = msg('t.W', [
      field({ name: 'f', type: 'TYPE_MESSAGE', typeName: `.google.protobuf.${type}` }),
    ]);
    const check = (value: unknown) => validateRequestAgainstSchema({ f: value }, schema);
    expect(check(good)).toMatchObject({ valid: true });
    expect(JSON.stringify(check(bad))).toContain(problem);
  });

  it('checks well-known types by their JSON form', () => {
    const wkt = (type: string) =>
      msg('t.W', [
        field({ name: 'f', type: 'TYPE_MESSAGE', typeName: `.google.protobuf.${type}` }),
      ]);
    const valid = (type: string, f: unknown) =>
      validateRequestAgainstSchema({ f }, wkt(type)).valid;
    const good: Array<[string, unknown]> = [
      ['StringValue', 'x'],
      ['BoolValue', false],
      ['Int32Value', 3],
      ['Int64Value', '3'],
      ['Value', 'text'],
      ['Value', [1, null]],
      ['ListValue', [1]],
      ['Struct', { a: 1 }],
      ['Timestamp', '2026-01-01T00:00:00Z'],
      ['Duration', '1s'],
      ['Empty', {}],
    ];
    for (const [type, value] of good) expect([type, valid(type, value)]).toEqual([type, true]);
    const bad: Array<[string, unknown]> = [
      ['StringValue', { value: 'x' }],
      ['BoolValue', 'yes'],
      ['Int32Value', {}],
      ['ListValue', {}],
      ['Struct', 'x'],
      ['Timestamp', 5],
    ];
    for (const [type, value] of bad) expect([type, valid(type, value)]).toEqual([type, false]);
  });
});

describe('every scalar type', () => {
  const scalars = ALL_TYPES.filter(
    (t) => t !== 'TYPE_MESSAGE' && t !== 'TYPE_ENUM' && t !== 'TYPE_GROUP'
  );
  const schema = msg(
    't.All',
    scalars.map((type, i) => field({ name: `f${i}`, number: i + 1, type }))
  );

  it('prints the proto keyword for each scalar type', () => {
    const out = formatMessageSchemaForDisplay(schema);
    for (const keyword of [
      'double',
      'float',
      'int64',
      'uint64',
      'int32',
      'fixed64',
      'fixed32',
      'bool',
      'string',
      'bytes',
      'uint32',
      'sfixed32',
      'sfixed64',
      'sint32',
      'sint64',
    ])
      expect(out).toMatch(new RegExp(`  ${keyword} f\\d+ = `));
    expect(out).not.toContain('unknown');
  });

  it('prints the proto keyword for each scalar in generated protos and "unknown" otherwise', () => {
    const scope = createSchemaScope();
    scope.messages.set('t.All', schema);
    const odd = msg('t.Odd', [field({ name: 'g', type: 'TYPE_GROUP' })]);
    scope.messages.set('t.Odd', odd);
    const info = buildServiceInfo(
      {
        name: 'S',
        method: [{ name: 'M', inputType: 't.All', outputType: 't.Odd' }],
      },
      't',
      scope
    );
    const proto = generateProtoFromReflection('t.S', info);
    expect(proto).toContain('sint64 f14 = 15;');
    expect(proto).toContain('unknown g = 1;');
  });

  it('accepts a number or numeric string for every numeric type and rejects other values', () => {
    const numeric = scalars.filter((t) => !['TYPE_BOOL', 'TYPE_STRING', 'TYPE_BYTES'].includes(t));
    for (const type of numeric) {
      const s = msg('t.N', [field({ name: 'n', type })]);
      expect(validateRequestAgainstSchema({ n: 1 }, s).valid).toBe(true);
      expect(validateRequestAgainstSchema({ n: '1' }, s).valid).toBe(true);
      expect(validateRequestAgainstSchema({ n: false }, s).errors).toEqual([
        'Field n: expected number',
      ]);
    }
  });
});

describe('formatMessageSchemaForDisplay', () => {
  it('prints labels and short type names', () => {
    const out = formatMessageSchemaForDisplay(
      msg('p.M', [
        field({ name: 'a', number: 1, type: 'TYPE_MESSAGE', typeName: '.p.Other' }),
        field({ name: 'b', number: 2, type: 'TYPE_ENUM', label: 'LABEL_REPEATED' }),
        field({ name: 'c', number: 3, type: 'TYPE_INT64', label: 'LABEL_REQUIRED' }),
      ])
    );
    expect(out).toBe(
      [
        'message M {',
        '  Other a = 1;',
        '  repeated TYPE_ENUM b = 2;',
        '  required int64 c = 3;',
        '}',
      ].join('\n')
    );
  });
});

describe('generateProtoFromReflection', () => {
  const build = (): ReflectionServiceInfo => {
    const scope = createSchemaScope();
    const child = msg('acme.v1.Child', [field({ name: 'id', number: 1, type: 'TYPE_UINT32' })]);
    const req = msg('acme.v1.Req', [
      field({ name: 'child', number: 1, type: 'TYPE_MESSAGE', typeName: 'acme.v1.Child' }),
      field({ name: 'kind', number: 2, type: 'TYPE_ENUM', label: 'LABEL_REPEATED' }),
      field({ name: 'ghost', number: 3, type: 'TYPE_MESSAGE', typeName: 'acme.v1.Ghost' }),
      field({ name: 'raw', number: 4, type: 'TYPE_BYTES' }),
    ]);
    const res = msg('acme.v1.Res', []);
    for (const s of [child, req, res]) scope.messages.set(s.fullName, s);
    return buildServiceInfo(
      {
        name: 'Greeter',
        method: [
          {
            name: 'Chat',
            inputType: '.acme.v1.Req',
            outputType: 'acme.v1.Res',
            clientStreaming: true,
            serverStreaming: true,
          },
          { name: 'Unary', inputType: 'acme.v1.Req', outputType: 'acme.v1.Res' },
        ],
      },
      'acme.v1',
      scope
    );
  };

  it('emits package, reachable messages and streaming rpc signatures', () => {
    const proto = generateProtoFromReflection('acme.v1.Greeter', build());
    expect(proto).toContain('package acme.v1;');
    expect(proto).toContain('message Req {');
    expect(proto).toContain('  Child child = 1;');
    expect(proto).toContain('  repeated TYPE_ENUM kind = 2;'.replace('TYPE_ENUM', 'string'));
    expect(proto).toContain('  Ghost ghost = 3;');
    expect(proto).toContain('  bytes raw = 4;');
    expect(proto).toContain('message Child {');
    expect(proto).toContain('  uint32 id = 1;');
    expect(proto).toContain('rpc Chat (stream Req) returns (stream Res);');
    expect(proto).toContain('rpc Unary (Req) returns (Res);');
  });

  it('omits the package line for an unqualified service and handles methods without schemas', () => {
    const proto = generateProtoFromReflection('Greeter', {
      name: 'Greeter',
      fullName: 'Greeter',
      methods: [
        // A malformed reflection answer: no message schemas at all.
        {
          name: 'Ping',
          fullName: 'Greeter/Ping',
          inputType: '',
          outputType: '',
          clientStreaming: false,
          serverStreaming: false,
        } as unknown as ReflectionMethodInfo,
      ],
    });
    expect(proto).not.toContain('package');
    expect(proto).toContain('service Greeter {');
    expect(proto).toContain('rpc Ping () returns ();');
  });
});
