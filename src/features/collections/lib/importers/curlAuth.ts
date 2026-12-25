import type { AuthConfig, KeyValue } from '@/types';
import type { Credentials } from './curlProxy';
import type { ImportWarning } from './types';

export interface CurlAuthOptions {
  bearer: string | undefined;
  credentials: Credentials | undefined;
  scheme: 'basic' | 'digest' | 'ntlm' | 'negotiate';
  /** `--aws-sigv4` value: `provider1[:provider2[:region[:service]]]`. */
  awsSigV4: string | undefined;
  /** Host name of the request, where curl looks for a region and service left out. */
  host: string;
  headers: KeyValue[];
}

/**
 * The auth a cURL command asks for. A scheme Restura cannot do becomes no auth
 * with a warning, never Basic: that would send the credentials to the server.
 */
export function curlAuth(
  { bearer, credentials, scheme, awsSigV4, host, headers }: CurlAuthOptions,
  warnings: ImportWarning[]
): AuthConfig {
  if (awsSigV4 !== undefined) return awsAuth(awsSigV4, credentials, host, headers, warnings);
  if (bearer !== undefined) return { type: 'bearer', bearer: { token: bearer } };
  if (scheme === 'negotiate') {
    warnings.push({ kind: 'unsupported-option', option: '--negotiate (no auth was set)' });
    return { type: 'none' };
  }
  if (!credentials) return { type: 'none' };
  if (scheme === 'digest') return { type: 'digest', digest: credentials };
  if (scheme === 'ntlm') return { type: 'ntlm', ntlm: credentials };
  return { type: 'basic', basic: credentials };
}

function awsAuth(
  value: string,
  credentials: Credentials | undefined,
  host: string,
  headers: KeyValue[],
  warnings: ImportWarning[]
): AuthConfig {
  const [provider = '', , region, service] = value.split(':');
  if (provider.toLowerCase() !== 'aws') {
    warnings.push({
      kind: 'unsupported-option',
      option: `--aws-sigv4 ${provider} (only aws; no auth was set)`,
    });
    return { type: 'none' };
  }
  // curl's rule: `service.region.amazonaws.com`.
  const labels = host.split('.');
  const named = labels.length > 3 ? labels : [];
  // Restura sends the session token itself, as the same (signed) header.
  const at = headers.findIndex((h) => h.key.toLowerCase() === 'x-amz-security-token');
  const sessionToken = at === -1 ? undefined : headers.splice(at, 1)[0]?.value;
  return {
    type: 'aws-signature',
    awsSignature: {
      accessKey: credentials?.username ?? '',
      secretKey: credentials?.password ?? '',
      region: region || named[1] || 'us-east-1',
      service: service || named[0] || 'execute-api',
      ...(sessionToken ? { sessionToken } : {}),
    },
  };
}
