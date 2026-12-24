import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { create, toBinary } from '@bufbuild/protobuf';
import { FileDescriptorProtoSchema } from '@bufbuild/protobuf/wkt';
import * as protobuf from 'protobufjs';
import descriptorExt from 'protobufjs/ext/descriptor';
import { describe, expect, it } from 'vitest';
import {
  callKindOf,
  descriptorsFromDescriptorSet,
  inputFromJson,
  outputToJson,
  registryFromDescriptors,
  registryFromProtoText,
  resolveMethod,
} from './grpc-registry';

const ECHO_PROTO = readFileSync(resolve(__dirname, '../../e2e/mocks/proto/echo.proto'), 'utf8');
const SERVICE = 'echo.v1.EchoService';

/** Encode the echo proto to per-file base64 FileDescriptorProtos (reflection shape). */
function echoFileDescriptorsBase64(): string[] {
  const root = protobuf.parse(ECHO_PROTO, { keepCase: true }).root;
  root.resolveAll();
  const set = root.toDescriptor('proto3') as unknown as {
    file: protobuf.Message[];
  };
  return set.file.map((f) => {
    const bytes = descriptorExt.FileDescriptorProto.encode(f).finish();
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  });
}

describe('grpc-registry: registryFromProtoText', () => {
  it('resolves the service and all four methods from .proto text', () => {
    const service = registryFromProtoText(ECHO_PROTO).getService(SERVICE);
    expect(service).toBeDefined();
    expect(service!.methods.map((m) => m.name).sort()).toEqual([
      'BidirectionalEcho',
      'ClientStreamingEcho',
      'ServerStreamingEcho',
      'UnaryEcho',
    ]);
  });

  it('maps each methodKind to the Restura call kind', () => {
    const registry = registryFromProtoText(ECHO_PROTO);
    const kind = (m: string) => callKindOf(resolveMethod(registry, SERVICE, m).method);
    expect(kind('UnaryEcho')).toBe('unary');
    expect(kind('ServerStreamingEcho')).toBe('server-streaming');
    expect(kind('ClientStreamingEcho')).toBe('client-streaming');
    expect(kind('BidirectionalEcho')).toBe('bidirectional-streaming');
  });

  it('throws clearly for an unknown service or method', () => {
    const registry = registryFromProtoText(ECHO_PROTO);
    expect(() => resolveMethod(registry, 'echo.v1.Nope', 'UnaryEcho')).toThrow(/not found/i);
    expect(() => resolveMethod(registry, SERVICE, 'Nope')).toThrow(/not found/i);
  });

  it('parses input JSON, accepting camelCase fields', () => {
    const { method } = resolveMethod(registryFromProtoText(ECHO_PROTO), SERVICE, 'UnaryEcho');
    expect((inputFromJson(method, { message: 'hi', count: 2 }) as { count: number }).count).toBe(2);
  });

  it('qualifies message-typed and nested field references', () => {
    // protobufjs emits short type_names for message fields; bufbuild needs FQNs.
    const proto = `syntax = "proto3";
package t.v1;
message Outer {
  Inner inner = 1;
  repeated Inner items = 2;
  Nested.Leaf leaf = 3;
}
message Inner { string name = 1; }
message Nested { message Leaf { int32 n = 1; } }`;
    const registry = registryFromProtoText(proto);
    const outer = registry.getMessage('t.v1.Outer');
    expect(outer).toBeDefined();
    const fieldType = (name: string) =>
      outer!.fields.find((f) => f.name === name)?.message?.typeName;
    expect(fieldType('inner')).toBe('t.v1.Inner');
    expect(fieldType('items')).toBe('t.v1.Inner');
    expect(fieldType('leaf')).toBe('t.v1.Nested.Leaf');
  });

  it('qualifies map fields (synthetic nested map-entry message)', () => {
    const registry = registryFromProtoText(`syntax = "proto3";
package t.v1;
enum Color { COLOR_UNSPECIFIED = 0; }
message Bag { map<string, int32> counts = 1; map<string, Color> colors = 2; }`);
    const field = (n: string) => registry.getMessage('t.v1.Bag')!.fields.find((f) => f.name === n);
    expect(field('counts')).toMatchObject({ fieldKind: 'map', mapKind: 'scalar' });
    expect(field('colors')).toMatchObject({ fieldKind: 'map', mapKind: 'enum' });
  });

  it('serialises a snake_case output field as its camelCase jsonName', () => {
    const { method } = resolveMethod(
      registryFromProtoText(ECHO_PROTO),
      SERVICE,
      'ClientStreamingEcho'
    );
    // EchoSummary has `message_count`; proto3 JSON must emit `messageCount`.
    const summary = create(method.output, { messageCount: 3, concatenated: 'a|b|c' });
    expect(outputToJson(method, summary)).toEqual({ messageCount: 3, concatenated: 'a|b|c' });
  });
});

describe('grpc-registry: registryFromDescriptors', () => {
  it('builds a working registry from reflection-style base64 descriptors', () => {
    const registry = registryFromDescriptors(echoFileDescriptorsBase64());
    const { method } = resolveMethod(registry, SERVICE, 'UnaryEcho');
    expect(callKindOf(method)).toBe('unary');
  });

  it('throws when given no descriptors', () => {
    expect(() => registryFromDescriptors([])).toThrow(/no reflection descriptors/i);
  });

  it('repairs explicit-empty json_name from proto-loader-style reflection descriptors', () => {
    // The base64 descriptors above come from protobufjs toDescriptor WITHOUT
    // repair — the same shape @grpc/proto-loader-based servers serve over
    // reflection, where every field carries `json_name: ""`. bufbuild reads a
    // present json_name verbatim, so without the fix every output field
    // serialises under the key "" (regression: desktop Discover → invoke
    // rendered `{"": 0}` instead of the reply).
    const registry = registryFromDescriptors(echoFileDescriptorsBase64());
    const { method } = resolveMethod(registry, SERVICE, 'UnaryEcho');
    expect(method.output.fields.map((f) => f.jsonName)).toEqual(['message', 'index']);

    const reply = create(method.output, { message: 'echo: ping', index: 0 });
    expect(outputToJson(method, reply)).toEqual({ message: 'echo: ping', index: 0 });
  });

  it('derives camelCase json names for snake_case fields in reflection descriptors', () => {
    const registry = registryFromDescriptors(echoFileDescriptorsBase64());
    const { method } = resolveMethod(registry, SERVICE, 'ClientStreamingEcho');
    // EchoSummary has `message_count`; proto3 JSON must emit `messageCount`.
    const summary = create(method.output, { messageCount: 3, concatenated: 'a|b|c' });
    expect(outputToJson(method, summary)).toEqual({ messageCount: 3, concatenated: 'a|b|c' });
  });
});

// google.protobuf.Any needs the type registry to (de)serialise its `@type`
// payload; without it every call whose message carries an Any threw.
describe('google.protobuf.Any JSON round-trip', () => {
  const ANY_PROTO = `syntax = "proto3";
package anyt.v1;
import "google/protobuf/any.proto";
message Inner { string x = 1; }
message Envelope { google.protobuf.Any payload = 1; repeated google.protobuf.Any extra = 2; }
service AnyService { rpc Wrap(Envelope) returns (Envelope); }`;
  const INNER = { '@type': 'type.googleapis.com/anyt.v1.Inner', x: 'hi' };

  it('decodes an Any-bearing response with the resolved method registry', () => {
    const registry = registryFromProtoText(ANY_PROTO);
    const { method } = resolveMethod(registry, 'anyt.v1.AnyService', 'Wrap');
    const msg = inputFromJson(method, { payload: INNER, extra: [INNER] });
    expect(outputToJson(method, msg)).toEqual({ payload: INNER, extra: [INNER] });
  });

  it('decodes Any with an explicit registry when the method was not resolved', () => {
    const registry = registryFromProtoText(ANY_PROTO);
    const method = registry.getService('anyt.v1.AnyService')!.methods[0]!;
    const msg = inputFromJson(method, { payload: INNER }, { registry });
    expect(outputToJson(method, msg, { registry })).toEqual({ payload: INNER, extra: [] });
  });

  it('works for descriptors from reflection too', () => {
    const registry = registryFromProtoText(ANY_PROTO);
    const file = registry.getService('anyt.v1.AnyService')!.file;
    const fromReflection = registryFromDescriptors([
      btoa(String.fromCharCode(...toBinary(FileDescriptorProtoSchema, file.proto))),
    ]);
    const { method } = resolveMethod(fromReflection, 'anyt.v1.AnyService', 'Wrap');
    const msg = inputFromJson(method, { payload: INNER });
    expect(outputToJson(method, msg)).toMatchObject({ payload: INNER });
  });
});

describe('grpc-registry: empty input', () => {
  it('refuses a descriptor set without files, and one that is not a set', () => {
    expect(() => descriptorsFromDescriptorSet(new Uint8Array())).toThrow('contains no files');
    expect(() => descriptorsFromDescriptorSet(new Uint8Array([0x0a, 0xff]))).toThrow(
      'Not a valid FileDescriptorSet'
    );
  });

  it('reads a missing message as the empty one, with or without a registry', () => {
    const registry = registryFromProtoText(
      'syntax = "proto3"; message M { string a = 1; } service S { rpc R(M) returns (M); }'
    );
    const method = registry.getService('S')?.methods[0];
    if (!method) throw new Error('no method');
    const empty = inputFromJson(method, null);
    expect(outputToJson(method, empty)).toEqual({ a: '' });
    expect(outputToJson(method, empty, { registry })).toEqual({ a: '' });
  });
});
