/**
 * Services + methods (with input/output message schemas) of a schema the user
 * uploaded (`.proto`, several `.proto` files, or a FileDescriptorSet), in the
 * same `ReflectionServiceInfo` shape reflection produces — so the method
 * picker and request-template generation treat both sources alike.
 */
import { descriptorsFromProtoFiles } from '@shared/protocol/grpc-registry';
import type {
  GrpcMethodType,
  GrpcRequest,
  GrpcSchemaSnapshot,
  ReflectionMethodInfo,
  ReflectionServiceInfo,
} from '@/types';
import { uploadedDescriptors } from './protoUpload';
import {
  cacheMessageTypes,
  createSchemaScope,
  parseFileDescriptor,
} from './reflection/protoParser';
import { buildServiceInfo } from './reflection/serviceDiscovery';

/** Descriptors of an *uploaded* schema; reflection snapshots (no label) are not uploads. */
function uploadDescriptors(schema: GrpcSchemaSnapshot | undefined): string[] | null {
  if (!schema) return null;
  if (schema.kind === 'proto') {
    return descriptorsFromProtoFiles([{ path: schema.fileName, content: schema.text }]);
  }
  return uploadedDescriptors(schema)?.descriptors ?? null;
}

export interface MethodPickerState {
  /** Uploaded services first, then reflection's (deduplicated by full name). */
  services: ReflectionServiceInfo[];
  selectedService: ReflectionServiceInfo | null;
  selectedMethod: ReflectionMethodInfo | null;
  /** The selected service came from the upload (selection = the request's own service/method). */
  uploadedSelected: boolean;
  isUploaded: (serviceFullName: string) => boolean;
}

/**
 * Merge uploaded and reflected services for the method picker. An uploaded
 * service is selected by the request's service/method; reflection keeps its
 * own selection state.
 */
export function mergeMethodPicker(input: {
  uploaded: ReflectionServiceInfo[];
  reflected: ReflectionServiceInfo[];
  reflectedService: ReflectionServiceInfo | null;
  reflectedMethod: ReflectionMethodInfo | null;
  service: string;
  method: string;
}): MethodPickerState {
  const names = new Set(input.uploaded.map((s) => s.fullName));
  const uploadedService = input.uploaded.find((s) => s.fullName === input.service);
  return {
    services: [...input.uploaded, ...input.reflected.filter((s) => !names.has(s.fullName))],
    selectedService: uploadedService ?? input.reflectedService,
    selectedMethod: uploadedService
      ? (uploadedService.methods.find((m) => m.name === input.method) ?? null)
      : input.reflectedMethod,
    uploadedSelected: uploadedService !== undefined,
    isUploaded: (name) => names.has(name),
  };
}

export function servicesFromUploadedSchema(
  schema: GrpcSchemaSnapshot | undefined
): ReflectionServiceInfo[] {
  try {
    const descriptors = uploadDescriptors(schema);
    if (!descriptors?.length) return [];
    // Cache every file's message types first: a service's input type may live
    // in an imported file that comes later in the set.
    const parsed = descriptors.map(parseFileDescriptor);
    const scope = createSchemaScope();
    for (const fd of parsed) cacheMessageTypes(fd, scope);
    const services: ReflectionServiceInfo[] = [];
    for (const fd of parsed) {
      for (const svc of fd.service ?? []) {
        services.push({ ...buildServiceInfo(svc, fd.package || '', scope), descriptors });
      }
    }
    return services;
  } catch {
    // An unparsable upload was already reported by the uploader.
    return [];
  }
}

/** Call type of a method from its streaming flags. */
export function grpcMethodType(method: {
  clientStreaming?: boolean;
  serverStreaming?: boolean;
}): GrpcMethodType {
  if (method.clientStreaming && method.serverStreaming) return 'bidirectional-streaming';
  if (method.serverStreaming) return 'server-streaming';
  if (method.clientStreaming) return 'client-streaming';
  return 'unary';
}

/**
 * Request patch for "Clear uploaded schema": drops the upload, and with it the
 * services it contributed to the picker. Reflection's services stay. The
 * selected service/method are reset only when reflection does not offer that
 * service, so a request pointed at a reflected service keeps its selection.
 */
export function uploadClearPatch(
  request: Pick<GrpcRequest, 'service'>,
  reflected: readonly Pick<ReflectionServiceInfo, 'fullName'>[]
): Pick<GrpcRequest, 'schema'> & Partial<Pick<GrpcRequest, 'service' | 'method'>> {
  const reflectedSelection = reflected.some((s) => s.fullName === request.service);
  return reflectedSelection
    ? { schema: undefined }
    : { schema: undefined, service: '', method: '' };
}
