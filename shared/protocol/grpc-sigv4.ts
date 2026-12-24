/**
 * AWS SigV4 for gRPC calls (#1098), signed by the backend that dials the call
 * (Electron main per transport attempt, the CLI per call), never the renderer
 * (ADR-0016, ADR-0007).
 *
 * A gRPC body is a stream of length-prefixed messages: for client and bidi
 * calls it isn't known when the headers go out, and connect-node frames and
 * may compress it after any hook could see it. So gRPC requests are signed
 * with `x-amz-content-sha256: UNSIGNED-PAYLOAD`, the mode AWS services that
 * front gRPC (VPC Lattice) require anyway. What is signed: `POST`, the method
 * path (`/pkg.Service/Method`, behind any path prefix), the `host` (the
 * HTTP/2 `:authority`, exactly as the transport sends it), `x-amz-date`,
 * `x-amz-content-sha256` and, for temporary credentials, `x-amz-security-token`. Other metadata is not signed: the transport adds and reorders its own headers, which would break
 * a signature over them.
 */
import { type SigV4Credentials, signSigV4 } from './auth-signer';

export type GrpcSigV4Credential = Pick<
  SigV4Credentials,
  'accessKey' | 'secretKey' | 'region' | 'service' | 'sessionToken'
>;

/**
 * The SigV4 metadata (lowercase keys) for one gRPC call to `methodUrl`, the
 * full URL of the call (`https://host[:port]/prefix/pkg.Service/Method`).
 * `authority` is the host the wire carries when it differs from `URL.host`
 * (Node's HTTP/2 client always sends the port). Throws when a credential
 * field is missing.
 */
export async function grpcSigV4Metadata(
  methodUrl: string,
  cred: GrpcSigV4Credential,
  authority?: string
): Promise<Record<string, string>> {
  const signed = await signSigV4(
    {
      method: 'POST',
      url: methodUrl,
      headers: {},
      body: undefined,
      unsignedPayload: true,
      ...(authority ? { authority } : {}),
    },
    // The canonical URI is the method path as sent: gRPC names never need
    // re-encoding, so the non-S3 double-encode default is harmless.
    cred
  );
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(signed)) out[k.toLowerCase()] = v;
  return out;
}
