import type { Interceptor } from '@connectrpc/connect';
import { type GrpcSigV4Credential, grpcSigV4Metadata } from '@shared/protocol/grpc-sigv4';
import type { GrpcRequestConfig } from '../ipc/ipc-validators';
import { requiredSecretResolver } from '../security/required-secret';

/**
 * AWS SigV4 for a desktop gRPC call (#1098): a connect-node interceptor that
 * signs each request right before it goes out, over that attempt's own URL and
 * time, so a native-gRPC attempt the peer refused is re-signed when it is
 * retried over Connect (ADR-0016: sign at the wire, per upstream request).
 * The secret key resolves here, in main (keychain handles too, ADR-0007), on
 * each request: an unavailable one fails the call before it is sent, never
 * signs with an empty key. Undefined for other auth.
 */
export function grpcSigV4Interceptors(auth: GrpcRequestConfig['auth']): Interceptor[] | undefined {
  if (auth?.type !== 'aws-signature' || !auth.awsSignature) return undefined;
  const aws = auth.awsSignature;
  return [
    (next) => async (req) => {
      const cred: GrpcSigV4Credential = {
        accessKey: aws.accessKey,
        secretKey: requiredSecretResolver(aws.secretKey),
        region: aws.region,
        service: aws.service,
      };
      for (const [key, value] of Object.entries(await grpcSigV4Metadata(req.url, cred))) {
        req.header.set(key, value);
      }
      return next(req);
    },
  ];
}
