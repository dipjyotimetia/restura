/**
 * The light half of the gRPC protocol module: metadata, defaults and variable
 * injection. The registry entry (`registry/bootstrap`) pairs it with a lazy
 * load of `./protocol`, so the transport (protobuf codecs, Connect / gRPC-Web
 * clients, reflection) loads on the first gRPC run, not in the entry chunk.
 */
import { v4 as uuidv4 } from 'uuid';
import type { ProtocolMeta } from '@/features/registry/lazyProtocol';
import { injectString } from '@/features/workflows/lib/variableHelpers';
import type { GrpcRequest, Request } from '@/types';
import { substituteJsonMessage } from './lib/grpcMessageVars';

export function createDefaultGrpcRequest(): GrpcRequest {
  return {
    id: uuidv4(),
    name: 'New gRPC Request',
    type: 'grpc',
    methodType: 'unary',
    url: '',
    service: '',
    method: '',
    metadata: [],
    message: '',
    auth: { type: 'none' },
  };
}

export function injectGrpcVariables(
  request: Request,
  variables: Record<string, string>,
  secretNames?: readonly string[]
): Request {
  if (request.type !== 'grpc') return request;
  const grpc = request as GrpcRequest;
  const inject = (text: string) => injectString(text, variables, secretNames);
  return {
    ...grpc,
    url: inject(grpc.url),
    service: inject(grpc.service),
    method: inject(grpc.method),
    metadata: grpc.metadata.map((m) => ({
      ...m,
      key: inject(m.key),
      value: inject(m.value),
    })),
    // `message` is a JSON string the user authored. Substitute into the raw
    // text (no re-serialise, so big ints keep their digits), JSON-escaping
    // values that land inside string literals (G-14).
    message: substituteJsonMessage(grpc.message, inject),
  };
}

export const grpcProtocolMeta: ProtocolMeta = {
  id: 'grpc',
  label: 'gRPC',
  tabType: 'grpc',
  defaultRequest: createDefaultGrpcRequest,
  injectVariables: injectGrpcVariables,
};
