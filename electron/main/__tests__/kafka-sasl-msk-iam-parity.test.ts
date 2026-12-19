import { Sha256 } from '@aws-crypto/sha256-js';
import { generateMskIamToken, MSK_IAM_USER_AGENT } from '@shared/protocol/kafka-sasl-token';
import { HttpRequest } from '@smithy/protocol-http';
import { SignatureV4 } from '@smithy/signature-v4';
import { describe, expect, it } from 'vitest';

/**
 * Byte parity of the shared Web Crypto MSK IAM signer with the
 * `@smithy/signature-v4` implementation it replaced: same presign request,
 * same query order and encoding, same base64url token.
 */
const FIXED_NOW = Date.UTC(2026, 9, 18, 12, 0, 0);
const KEYS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
};

async function smithyToken(
  region: string,
  credentials: { accessKeyId: string; secretAccessKey: string; sessionToken?: string },
  nowMs: number
): Promise<string> {
  const hostname = `kafka.${region}.amazonaws.com`;
  const request = new HttpRequest({
    method: 'GET',
    protocol: 'https:',
    hostname,
    path: '/',
    headers: { host: hostname },
    query: { Action: 'kafka-cluster:Connect' },
  });
  const signer = new SignatureV4({ credentials, region, service: 'kafka-cluster', sha256: Sha256 });
  const signed = await signer.presign(request, { expiresIn: 900, signingDate: new Date(nowMs) });
  const query = { ...(signed.query as Record<string, string>), 'User-Agent': MSK_IAM_USER_AGENT };
  const parts = Object.entries(query).map(
    ([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`
  );
  return `https://${hostname}/?${parts.join('&')}`;
}

function decode(token: string): string {
  return Buffer.from(token, 'base64url').toString('utf8');
}

describe('MSK IAM token parity with @smithy/signature-v4', () => {
  const cases = [
    { name: 'long-term keys', region: 'us-east-1', credentials: KEYS },
    {
      name: 'temporary keys with a session token',
      region: 'ap-southeast-2',
      credentials: { ...KEYS, sessionToken: 'FwoGZXIvYXdzEXAMPLE+/=token' },
    },
    { name: 'GovCloud region', region: 'us-gov-west-1', credentials: KEYS },
  ];

  for (const { name, region, credentials } of cases) {
    it(`signs the same URL and token bytes (${name})`, async () => {
      const expected = await smithyToken(region, credentials, FIXED_NOW);
      const { value } = await generateMskIamToken(region, credentials, FIXED_NOW);
      const actual = decode(value);
      expect(new URL(actual).searchParams.get('X-Amz-Signature')).toBe(
        new URL(expected).searchParams.get('X-Amz-Signature')
      );
      expect(actual).toBe(expected);
      expect(value).toBe(Buffer.from(expected, 'utf8').toString('base64url'));
    });
  }
});
