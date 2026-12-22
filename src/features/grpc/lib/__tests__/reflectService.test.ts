import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { GrpcRequest, ReflectionResult } from '@/types';

const discover = vi.fn<() => Promise<Partial<ReflectionResult>>>();
vi.mock('../grpcReflection', () => ({
  GrpcReflectionClient: vi.fn(function MockReflectionClient() {
    return { discoverServices: discover };
  }),
  generateProtoFromReflection: () => 'syntax = "proto3";',
  reflectionCredentialsFor: () => undefined,
}));

import { autoWriteOptions, reflectServiceForCall } from '../reflectService';

const service = { fullName: 'echo.v1.Echo', name: 'Echo', methods: [], descriptors: ['AA=='] };
const never = () => false;

function grpcTab(patch: Partial<GrpcRequest> = {}): { id: string; request: GrpcRequest } {
  const id = useRequestStore.getState().createNewRequest('grpc');
  useRequestStore.getState().updateRequest({ service: 'echo.v1.Echo', method: 'Unary', ...patch });
  const tab = useRequestStore.getState().tabs.find((t) => t.id === id);
  return { id, request: tab?.request as GrpcRequest };
}

describe('reflectServiceForCall', () => {
  beforeEach(() => useRequestStore.setState({ tabs: [], activeTabId: null }));

  it("returns the descriptors of the request's own service", async () => {
    discover.mockResolvedValue({ success: true, services: [service] });
    await expect(reflectServiceForCall(grpcTab().request, never)).resolves.toMatchObject({
      descriptors: ['AA=='],
      protoFileName: 'generated.proto',
    });
  });

  it('returns null without reflection, for an unlisted service or a refused URL', async () => {
    discover.mockResolvedValue({ success: false, services: [] });
    await expect(reflectServiceForCall(grpcTab().request, never)).resolves.toBeNull();
    discover.mockResolvedValue({ success: true, services: [service] });
    const other = grpcTab({ service: 'other.Service' }).request;
    await expect(reflectServiceForCall(other, never)).resolves.toBeNull();
  });

  it('stops as an abort when the send was cancelled meanwhile', async () => {
    discover.mockResolvedValue({ success: true, services: [service] });
    await expect(reflectServiceForCall(grpcTab().request, () => true)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('autoWriteOptions', () => {
  it('keeps a tab clean only for discovery writes that change nothing the user saved', () => {
    const { id } = grpcTab();
    expect(autoWriteOptions(id, false, { service: 'x' }).keepClean).toBe(false);
    expect(autoWriteOptions(id, true, { service: 'x' }).keepClean).toBe(true);
    useRequestStore.getState().linkTabToSavedRequest(id, 'saved');
    expect(autoWriteOptions(id, true, { service: 'echo.v1.Echo' }).keepClean).toBe(true);
    expect(autoWriteOptions(id, true, { service: 'x' }).keepClean).toBe(false);
  });
});
