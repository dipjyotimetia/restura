import { describe, expect, it } from 'vitest';
import { MAX_PROXY_TIMEOUT_MS } from './proxy-limits';
import { ProxyRequestBodySchema } from './proxy-schema';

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
