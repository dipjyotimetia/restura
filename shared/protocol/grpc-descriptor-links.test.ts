import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSync } from '@grpc/proto-loader';
import { ReflectionService } from '@grpc/reflection';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bytesToBase64 } from './base64';
import {
  descriptorsFromProtoFiles,
  inputFromJson,
  linkReflectedDescriptors,
  outputToJson,
  registryFromDescriptors,
  resolveMethod,
} from './grpc-registry';

const COMMON = `syntax = "proto3";
package acme.common;
message Money { string currency = 1; int64 units = 2; }
enum Color { COLOR_UNSPECIFIED = 0; RED = 1; }`;

const ORDERS = `syntax = "proto3";
package acme.orders.v1;
import "common.proto";
import "google/protobuf/empty.proto";
import "google/protobuf/struct.proto";
import "google/protobuf/timestamp.proto";
import "google/protobuf/wrappers.proto";
message Order {
  message Line { string sku = 1; acme.common.Money price = 2; }
  string id = 1;
  repeated Line lines = 2;
  acme.common.Color color = 3;
  google.protobuf.Timestamp at = 4;
  google.protobuf.StringValue note = 5;
  google.protobuf.Value extra = 6;
  map<string, acme.common.Money> totals = 7;
}
service Orders {
  rpc Get(Order) returns (Order);
  rpc Ping(google.protobuf.Empty) returns (google.protobuf.Empty);
}`;

const ORDER = {
  id: 'o1',
  lines: [{ sku: 's', price: { currency: 'AUD', units: '5' } }],
  color: 'RED',
  at: '2026-01-02T03:04:05Z',
  note: 'hi',
  extra: { a: [1, 'x', null, true] },
  totals: { t: { currency: 'USD', units: '9' } },
};

/** What a Node server using @grpc/reflection answers for a symbol. */
interface ReflectionImpl {
  fileContainingSymbol(symbol: string): { fileDescriptorProto: Uint8Array[] };
}

describe('linking the descriptors @grpc/reflection serves', () => {
  let dir: string;
  let reflected: string[];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'restura-reflect-'));
    writeFileSync(join(dir, 'common.proto'), COMMON);
    writeFileSync(join(dir, 'orders.proto'), ORDERS);
    const service = new ReflectionService(
      loadSync('orders.proto', { includeDirs: [dir], keepCase: true })
    );
    const impl = Object.values(service).find(
      (v): v is ReflectionImpl => typeof v?.fileContainingSymbol === 'function'
    );
    reflected = (impl?.fileContainingSymbol('acme.orders.v1.Orders').fileDescriptorProto ?? []).map(
      (bytes) => bytesToBase64(bytes)
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('loads a service whose proto imports other files and well-known types', () => {
    expect(reflected.length).toBeGreaterThan(1);
    const registry = registryFromDescriptors(reflected);
    const { method } = resolveMethod(registry, 'acme.orders.v1.Orders', 'Get');
    expect(outputToJson(method, inputFromJson(method, ORDER))).toEqual(ORDER);
    const ping = resolveMethod(registry, 'acme.orders.v1.Orders', 'Ping').method;
    expect(ping.input.typeName).toBe('google.protobuf.Empty');
  });

  it('gives consumers without a registry a set that links on its own', () => {
    const linked = linkReflectedDescriptors(reflected);
    expect(linkReflectedDescriptors(linked)).toBe(linked);
  });

  it('leaves a well-formed set alone', () => {
    const files = descriptorsFromProtoFiles([
      { path: 'common.proto', content: COMMON },
      { path: 'orders.proto', content: ORDERS },
    ]);
    expect(linkReflectedDescriptors(files)).toBe(files);
  });
});
