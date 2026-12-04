import { beforeEach, describe, expect, it } from 'vitest';
import { servicesFromUploadedSchema } from '../../uploadedServices';
import { clearReflectionCache } from '../protoParser';
import { generateRequestTemplate } from '../serviceDiscovery';

const WRAPPERS = `
syntax = "proto3";
package w.v1;
import "google/protobuf/wrappers.proto";
import "google/protobuf/field_mask.proto";
message Req {
  google.protobuf.StringValue s = 1;
  google.protobuf.BoolValue b = 2;
  google.protobuf.Int32Value i32 = 3;
  google.protobuf.Int64Value i64 = 4;
  google.protobuf.UInt64Value u64 = 5;
  google.protobuf.DoubleValue d = 6;
  google.protobuf.BytesValue by = 7;
  google.protobuf.FieldMask mask = 8;
}
service S { rpc Do(Req) returns (Req); }
`;

const proto = (field: string) => `
syntax = "proto3";
package same.v1;
message Inner { ${field} }
message Req { Inner inner = 1; }
service S { rpc Do(Req) returns (Req); }
`;

function templateOf(content: string): Record<string, unknown> {
  const svc = servicesFromUploadedSchema({ kind: 'proto', fileName: 'a.proto', text: content })[0];
  const schema = svc?.methods[0]?.inputMessageSchema;
  if (!schema) throw new Error('no schema');
  return JSON.parse(generateRequestTemplate(schema)) as Record<string, unknown>;
}

describe('request templates', () => {
  beforeEach(() => clearReflectionCache());

  it('G-9: wrapper types are bare scalars and FieldMask a string', () => {
    const t = templateOf(WRAPPERS);
    expect(typeof t.s).toBe('string');
    expect(t.b).toBe(false);
    expect(t.i32).toBe(0);
    expect(t.i64).toBe('0');
    expect(t.u64).toBe('0');
    expect(t.d).toBe(0);
    expect(t.by).toBe('');
    expect(t.mask).toBe('');
  });

  it('G-10: same-named types from different schemas do not collide', () => {
    const svcA = servicesFromUploadedSchema({
      kind: 'proto',
      fileName: 'a.proto',
      text: proto('string alpha = 1;'),
    })[0];
    // Loading a second schema with the same type names must not change A's template.
    const b = templateOf(proto('int32 beta = 1;'));
    const aSchema = svcA?.methods[0]?.inputMessageSchema;
    if (!aSchema) throw new Error('no schema');
    const a = JSON.parse(generateRequestTemplate(aSchema)) as { inner: Record<string, unknown> };
    expect(Object.keys(a.inner)).toEqual(['alpha']);
    expect(b).toEqual({ inner: { beta: 0 } });
  });

  it('G-10: nested structure survives cache eviction / clearing', () => {
    const svc = servicesFromUploadedSchema({
      kind: 'proto',
      fileName: 'a.proto',
      text: proto('string alpha = 1;'),
    })[0];
    const schema = svc?.methods[0]?.inputMessageSchema;
    if (!schema) throw new Error('no schema');
    clearReflectionCache();
    const t = JSON.parse(generateRequestTemplate(schema)) as { inner: Record<string, unknown> };
    expect(Object.keys(t.inner)).toEqual(['alpha']);
  });
});
