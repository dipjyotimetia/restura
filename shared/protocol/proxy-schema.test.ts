import { describe, expect, it } from 'vitest';
import { MAX_PROXY_TIMEOUT_MS } from './proxy-limits';
import { containsAuthHandle, ProxyRequestBodySchema } from './proxy-schema';

describe('ProxyRequestBodySchema timeout', () => {
  const base = { method: 'GET', url: 'https://example.com/' };

  it('accepts the 10-minute maximum the request settings UI allows', () => {
    expect(MAX_PROXY_TIMEOUT_MS).toBe(600_000);
    expect(ProxyRequestBodySchema.safeParse({ ...base, timeout: 600_000 }).success).toBe(true);
  });

  it('refuses a timeout above it', () => {
    expect(ProxyRequestBodySchema.safeParse({ ...base, timeout: 600_001 }).success).toBe(false);
  });
});

describe('containsAuthHandle', () => {
  const handle = { kind: 'handle', id: 'h1' } as const;
  const aws = { accessKey: 'a', region: 'r', service: 's' };
  const user = { username: 'u' };

  it.each([
    [{ type: 'aws-signature', awsSignature: { ...aws, secretKey: handle } }],
    [{ type: 'aws-signature', awsSignature: { ...aws, secretKey: 's', sessionToken: handle } }],
    [{ type: 'oauth1', oauth1: { consumerKey: 'k', consumerSecret: handle } }],
    [{ type: 'oauth1', oauth1: { consumerKey: 'k', consumerSecret: 's', accessToken: handle } }],
    [
      {
        type: 'oauth1',
        oauth1: {
          consumerKey: 'k',
          consumerSecret: 's',
          accessToken: 't',
          accessTokenSecret: handle,
        },
      },
    ],
    [{ type: 'ntlm', ntlm: { ...user, password: handle } }],
    [{ type: 'wsse', wsse: { ...user, password: handle } }],
    [{ type: 'digest', digest: { ...user, password: handle } }],
  ] as const)('finds the keychain handle in %j', (auth) => {
    expect(containsAuthHandle(auth)).toBe(true);
  });

  it.each([
    [undefined],
    [{ type: 'none' }],
    [{ type: 'aws-signature', awsSignature: { ...aws, secretKey: 's' } }],
    [{ type: 'oauth1', oauth1: { consumerKey: 'k', consumerSecret: 's' } }],
    [{ type: 'digest', digest: { ...user, password: 'p' } }],
  ] as const)('finds none in %j', (auth) => {
    expect(containsAuthHandle(auth)).toBe(false);
  });
});
