import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  GrpcRequest,
  GrpcSchemaSnapshot,
  HistoryItem,
  HistoryRequest,
  Request,
} from '@/types';
import {
  HISTORY_GRPC_UPLOAD_LIMIT,
  scrubHistoryItem,
  toHistoryRequest,
  useHistoryStore,
} from '../useHistoryStore';

const grpcRequest = (schema?: GrpcSchemaSnapshot): Request =>
  ({
    id: 'g1',
    type: 'grpc',
    name: 'g',
    methodType: 'unary',
    url: 'grpc.test:443',
    service: 'demo.v1.Greeter',
    method: 'SayHello',
    metadata: [],
    message: '{}',
    auth: { type: 'none' },
    timeout: 5000,
    ...(schema && { schema }),
  }) as GrpcRequest;

const reflected: GrpcSchemaSnapshot = {
  kind: 'descriptors',
  descriptors: ['AAAA', 'BBBB'],
  hash: 'h',
  fetchedAt: 1,
};
const uploadedProto: GrpcSchemaSnapshot = {
  kind: 'proto',
  fileName: 'demo.proto',
  text: 'syntax = "proto3";',
};
const uploadedSet: GrpcSchemaSnapshot = {
  kind: 'descriptors',
  descriptors: ['CCCC'],
  fileName: 'demo.binpb',
};

const schemaOf = (request: HistoryRequest) =>
  request.type === 'grpc' ? request.schema : 'not grpc';

describe('history keeps gRPC schema snapshots out (#1059)', () => {
  beforeEach(() => useHistoryStore.getState().clearHistory());

  it('drops a reflection snapshot and keeps the rest of the request', () => {
    const out = toHistoryRequest(grpcRequest(reflected));
    expect(out).not.toHaveProperty('schema');
    expect(out).toMatchObject({ service: 'demo.v1.Greeter', method: 'SayHello', timeout: 5000 });
  });

  it('keeps a small uploaded schema: it is the only one a non-reflecting server has', () => {
    expect(schemaOf(toHistoryRequest(grpcRequest(uploadedProto)))).toEqual(uploadedProto);
    expect(schemaOf(toHistoryRequest(grpcRequest(uploadedSet)))).toEqual(uploadedSet);
  });

  it('drops an uploaded schema over the history limit', () => {
    const big = 'x'.repeat(HISTORY_GRPC_UPLOAD_LIMIT + 1);
    const proto: GrpcSchemaSnapshot = { kind: 'proto', fileName: 'big.proto', text: big };
    const set: GrpcSchemaSnapshot = { kind: 'descriptors', descriptors: [big], fileName: 'b.pb' };
    expect(toHistoryRequest(grpcRequest(proto))).not.toHaveProperty('schema');
    expect(toHistoryRequest(grpcRequest(set))).not.toHaveProperty('schema');
  });

  it('addHistoryItem stores the entry without the reflection snapshot', () => {
    useHistoryStore.getState().addHistoryItem(grpcRequest(reflected));
    const item = useHistoryStore.getState().history[0];
    expect(item?.request).toBeDefined();
    expect(item?.request).not.toHaveProperty('schema');
  });

  it('the migration scrub drops it from an old entry', () => {
    const entry = { id: 'old', timestamp: 1, request: grpcRequest(reflected) } as HistoryItem;
    expect(scrubHistoryItem(entry).request).not.toHaveProperty('schema');
  });

  it('a same-version row is shrunk on load and rewritten once', async () => {
    const row = {
      state: {
        history: [
          { id: 'reflected', timestamp: 2, request: grpcRequest(reflected) },
          { id: 'upload', timestamp: 1, request: grpcRequest(uploadedProto) },
        ],
        favorites: [],
      },
      version: useHistoryStore.persist.getOptions().version,
    };
    const saved = new Map<string, unknown>([['history-storage', row]]);
    const setItem = vi.fn((name: string, value: unknown) => {
      saved.set(name, value);
    });
    const original = useHistoryStore.persist.getOptions().storage;
    useHistoryStore.persist.setOptions({
      storage: {
        getItem: (name) => structuredClone(saved.get(name)) as never,
        setItem,
        removeItem: (name) => {
          saved.delete(name);
        },
      },
    });
    try {
      await useHistoryStore.persist.rehydrate();
      const [first, second] = useHistoryStore.getState().history;
      expect(first?.request).not.toHaveProperty('schema');
      expect(second && schemaOf(second.request)).toEqual(uploadedProto);
      expect(setItem).toHaveBeenCalledTimes(1);
      const disk = JSON.stringify(saved.get('history-storage'));
      expect(disk).not.toContain('AAAA');
      expect(disk).toContain('demo.proto');

      setItem.mockClear();
      await useHistoryStore.persist.rehydrate();
      expect(setItem).not.toHaveBeenCalled();
    } finally {
      useHistoryStore.persist.setOptions({ storage: original });
    }
  });
});
