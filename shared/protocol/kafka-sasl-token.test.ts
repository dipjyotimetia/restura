import { describe, expect, it, vi } from 'vitest';
import { presignSigV4Url } from './auth-signer';
import {
  createMskIamTokenProvider,
  createRefreshingTokenProvider,
  generateMskIamToken,
  MSK_IAM_TOKEN_TTL_SECONDS,
  refreshLeadMs,
  TOKEN_REFRESH_SKEW_MS,
} from './kafka-sasl-token';

const FIXED_NOW = Date.UTC(2026, 9, 18, 12, 0, 0);
const KEYS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
};

function decode(token: string): string {
  const b64 = token.replace(/-/g, '+').replace(/_/g, '/');
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}

describe('generateMskIamToken', () => {
  it('signs the vector @smithy/signature-v4 produces, as unpadded base64url', async () => {
    const { value, expiresAt } = await generateMskIamToken('us-east-1', KEYS, FIXED_NOW);
    expect(value).not.toMatch(/[+/=]/);
    expect(decode(value)).toBe(
      [
        'https://kafka.us-east-1.amazonaws.com/?Action=kafka-cluster%3AConnect',
        'X-Amz-Algorithm=AWS4-HMAC-SHA256',
        'X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261018%2Fus-east-1%2Fkafka-cluster%2Faws4_request',
        'X-Amz-Date=20261018T120000Z',
        'X-Amz-Expires=900',
        'X-Amz-SignedHeaders=host',
        'X-Amz-Signature=bb09f872a077f1eda7e81a321931d5cdbc034331890e3597c97f3b87ae5d72f8',
        'User-Agent=restura-msk-iam-sasl-signer%2F1.0',
      ].join('&')
    );
    expect(expiresAt).toBe(FIXED_NOW + MSK_IAM_TOKEN_TTL_SECONDS * 1000);
  });

  it('hoists the session token before the algorithm and caps expiry at the credentials', async () => {
    const expiration = new Date(FIXED_NOW + 60_000);
    const { value, expiresAt } = await generateMskIamToken(
      'eu-west-1',
      { ...KEYS, sessionToken: 'tok+/=', expiration },
      FIXED_NOW
    );
    expect(decode(value)).toContain(
      'Action=kafka-cluster%3AConnect&X-Amz-Security-Token=tok%2B%2F%3D&X-Amz-Algorithm='
    );
    expect(expiresAt).toBe(expiration.getTime() - TOKEN_REFRESH_SKEW_MS);
  });
});

describe('presignSigV4Url payloadHash', () => {
  it('signs the empty-body hash only when asked', async () => {
    const creds = { accessKey: 'a', secretKey: 's', region: 'us-east-1', service: 'kafka-cluster' };
    const args = { method: 'GET', url: 'https://kafka.us-east-1.amazonaws.com/' };
    const now = new Date(FIXED_NOW);
    const unsigned = await presignSigV4Url(args, creds, { expiresIn: 60, now });
    expect(
      await presignSigV4Url(args, creds, { expiresIn: 60, now, payloadHash: 'unsigned' })
    ).toBe(unsigned);
    expect(
      await presignSigV4Url(args, creds, { expiresIn: 60, now, payloadHash: 'empty-body' })
    ).not.toBe(unsigned);
  });
});

describe('createRefreshingTokenProvider', () => {
  it('serves the cached token, refreshes near expiry, shares one fetch and never caches failures', async () => {
    let now = 0;
    let issued = 0;
    const fetchToken = vi.fn(async () => {
      issued += 1;
      if (issued === 2) throw new Error('idp down');
      return { value: `t${issued}`, expiresAt: now + 100_000 };
    });
    const provider = createRefreshingTokenProvider(fetchToken, () => now);
    const [a, b] = await Promise.all([provider(), provider()]);
    expect([a, b]).toEqual(['t1', 't1']);
    expect(fetchToken).toHaveBeenCalledTimes(1);
    now = 50_000;
    expect(await provider()).toBe('t1');
    expect(fetchToken).toHaveBeenCalledTimes(1);
    now = 100_000 - refreshLeadMs(100_000);
    await expect(provider()).rejects.toThrow('idp down');
    expect(await provider()).toBe('t3');
  });

  it('uses at least the fixed skew as lead and the real clock by default', async () => {
    expect(refreshLeadMs(-5)).toBe(TOKEN_REFRESH_SKEW_MS);
    const provider = createRefreshingTokenProvider(async () => ({
      value: 'x',
      expiresAt: Date.now() + 3_600_000,
    }));
    expect(await provider()).toBe('x');
  });
});

describe('createMskIamTokenProvider', () => {
  it('reloads credentials when it re-signs', async () => {
    const loadCredentials = vi.fn(async () => KEYS);
    const provider = createMskIamTokenProvider('us-east-1', loadCredentials);
    expect(decode(await provider())).toContain('kafka.us-east-1.amazonaws.com');
    expect(loadCredentials).toHaveBeenCalledTimes(1);
  });
});
