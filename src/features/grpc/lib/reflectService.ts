import { expiringLogin } from '@/lib/shared/connectLogin';
import { resolveGrpcReflectionConnect } from '@/lib/shared/connectSpec';
import { useRequestStore } from '@/store/useRequestStore';
import type { GrpcRequest } from '@/types';
import { GrpcReflectionClient, generateProtoFromReflection } from './grpcReflection';

/**
 * Store options for a selection written by discovery. Auto-discovery fills in a
 * blank tab, or re-selects what a saved request already has; neither is an edit,
 * so the tab keeps its clean state. Moving a saved request to another service or
 * method does change it.
 */
export function autoWriteOptions(
  tabId: string,
  auto: boolean,
  next: Partial<Pick<GrpcRequest, 'service' | 'method' | 'methodType'>>
): { keepClean: boolean } {
  if (!auto) return { keepClean: false };
  const tab = useRequestStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab?.savedRequestId) return { keepClean: true };
  const current = tab.request as GrpcRequest;
  return {
    keepClean: Object.entries(next).every(
      ([key, value]) => current[key as keyof typeof next] === value
    ),
  };
}

interface ReflectedCall {
  descriptors: string[] | undefined;
  protoContent: string;
  protoFileName: string;
}

/**
 * Look up the request's own service through server reflection, for an Invoke
 * pressed before auto-discovery has run. Credentials are attached: the user is
 * about to send them to this host with the call itself. Null when the server
 * has no reflection or doesn't list the service.
 */
export async function reflectServiceForCall(
  request: GrpcRequest,
  isCancelled: () => boolean
): Promise<ReflectedCall | null> {
  const refused = await expiringLogin({ requestId: request.id, auth: request.auth })?.();
  if (refused) return null;
  const spec = resolveGrpcReflectionConnect(request.url, request, { inheritAuth: true });
  if (!spec.ok) return null;
  const result = await new GrpcReflectionClient(
    spec.url,
    undefined,
    spec.credentials
  ).discoverServices();
  if (isCancelled()) throw new DOMException('Request cancelled', 'AbortError');
  const service = result.services.find((s) => s.fullName === request.service);
  if (!result.success || !service) return null;
  return {
    descriptors: service.descriptors,
    protoContent: generateProtoFromReflection(request.service, service),
    protoFileName: 'generated.proto',
  };
}
