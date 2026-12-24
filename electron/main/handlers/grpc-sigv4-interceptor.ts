import type { Interceptor } from '@connectrpc/connect';
import { type GrpcSigV4Credential, grpcSigV4Metadata } from '@shared/protocol/grpc-sigv4';
import type { GrpcRequestConfig } from '../ipc/ipc-validators';
import { requiredSecretResolver } from '../security/required-secret';

/**
 * The host the wire carries for this request. Node's HTTP/2 client (native
 * gRPC, Connect) sends `:authority` as `host:port` even for a default port,
 * which `URL.host` drops; its HTTP/1.1 client (gRPC-Web here) sends `Host`
 * without a default port, as `URL.host` does. The signed `host` must match.
 */
function wireAuthority(url: string, contentType: string | null): string {
  const u = new URL(url);
  if (contentType?.startsWith('application/grpc-web')) return u.host;
  return `${u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`;
}

/**
 * AWS SigV4 for a desktop gRPC call (#1098): a connect-node interceptor that
 * signs each request right before it goes out, over that attempt's own URL,
 * wire authority and time, so a native-gRPC attempt the peer refused is
 * re-signed when it is retried over Connect (ADR-0016: sign at the wire, per
 * upstream request). The secret key resolves here, in main (keychain handles
 * too, ADR-0007), on each request: an unavailable one, or AWS Signature with
 * no settings, fails the call before it is sent, never signs with nothing.
 * Undefined for other auth.
 */
export function grpcSigV4Interceptors(auth: GrpcRequestConfig['auth']): Interceptor[] | undefined {
  if (auth?.type !== 'aws-signature') return undefined;
  const aws = auth.awsSignature;
  return [
    (next) => async (req) => {
      if (!aws) throw new Error('AWS SigV4 auth selected but awsSignature config missing');
      const cred: GrpcSigV4Credential = {
        accessKey: aws.accessKey,
        secretKey: requiredSecretResolver(aws.secretKey),
        region: aws.region,
        service: aws.service,
        ...(aws.sessionToken !== undefined
          ? { sessionToken: requiredSecretResolver(aws.sessionToken) }
          : {}),
      };
      const authority = wireAuthority(req.url, req.header.get('content-type'));
      for (const [key, value] of Object.entries(
        await grpcSigV4Metadata(req.url, cred, authority)
      )) {
        req.header.set(key, value);
      }
      return next(req);
    },
  ];
}
