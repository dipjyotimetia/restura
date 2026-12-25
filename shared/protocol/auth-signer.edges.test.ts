import { describe, expect, it } from 'vitest';
import { applyAuth, inlineOnlySecretResolver, presignSigV4Url, signSigV4 } from './auth-signer';
import { canonicalSigV4Uri } from './sigv4-uri';

const creds = {
  accessKey: 'AKIAIOSFODNN7EXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  service: 's3',
};
const now = new Date('2013-05-24T00:00:00Z');

describe('inlineOnlySecretResolver', () => {
  it('resolves plain and inline values, empty for undefined', () => {
    expect(inlineOnlySecretResolver(undefined)).toBe('');
    expect(inlineOnlySecretResolver('plain')).toBe('plain');
    expect(inlineOnlySecretResolver({ kind: 'inline', value: 'v' } as never)).toBe('v');
  });

  it('refuses handles and external secrets', () => {
    expect(() => inlineOnlySecretResolver({ kind: 'handle', id: 'h' } as never)).toThrow(
      /Secret handle encountered/
    );
    expect(() =>
      inlineOnlySecretResolver({ kind: 'external', provider: 'p', ref: 'r' } as never)
    ).toThrow(/External secret encountered/);
  });
});

describe('presignSigV4Url edges', () => {
  it('requires every credential field', async () => {
    for (const missing of ['accessKey', 'secretKey', 'region', 'service'] as const) {
      await expect(
        presignSigV4Url(
          { method: 'GET', url: 'https://b.s3.amazonaws.com/k' },
          { ...creds, [missing]: '' },
          { expiresIn: 60 }
        )
      ).rejects.toThrow('AWS SigV4 requires accessKey, secretKey, region, and service');
    }
  });

  it('refuses a fractional expiry', async () => {
    await expect(
      presignSigV4Url({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, creds, {
        expiresIn: 1.5,
      })
    ).rejects.toThrow(/7 days/);
  });

  it('defaults the signing time to now', async () => {
    const url = new URL(
      await presignSigV4Url({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, creds, {
        expiresIn: 60,
      })
    );
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    expect(url.searchParams.get('X-Amz-Date')?.slice(0, 8)).toBe(today);
  });

  it('orders repeated query keys by value, so the signature does not depend on input order', async () => {
    const sign = (query: string) =>
      presignSigV4Url({ method: 'GET', url: `https://b.s3.amazonaws.com/k?${query}` }, creds, {
        expiresIn: 60,
        now,
      });
    const a = await sign('tag=b&tag=a');
    const b = await sign('tag=a&tag=b');
    expect(a).toBe(b);
    expect(a).toContain('?X-Amz-Algorithm=');
    expect(a.indexOf('tag=a')).toBeLessThan(a.indexOf('tag=b'));
  });

  it('double-encodes the path for non-S3 services unless told not to', async () => {
    const url = 'https://svc.example.com/a%20b';
    const plain = await presignSigV4Url(
      { method: 'GET', url },
      { ...creds, service: 'execute-api' },
      { expiresIn: 60, now }
    );
    const raw = await presignSigV4Url(
      { method: 'GET', url },
      { ...creds, service: 'execute-api', doubleEncodePath: false },
      { expiresIn: 60, now }
    );
    expect(plain).not.toBe(raw);
  });
});

describe('canonicalSigV4Uri', () => {
  it('normalises dot segments and keeps a trailing slash', () => {
    expect(canonicalSigV4Uri('/a/./b/../c/', true)).toBe('/a/c/');
    expect(canonicalSigV4Uri('/a b', true)).toBe('/a%20b');
    expect(canonicalSigV4Uri('/a%20b', true)).toBe('/a%2520b');
    expect(canonicalSigV4Uri('/', true)).toBe('/');
    expect(canonicalSigV4Uri('rel/x', true)).toBe('rel/x');
    expect(canonicalSigV4Uri('/a%20b', false)).toBe('/a%20b');
  });
});

describe('signSigV4 body hashing', () => {
  it('hashes an ArrayBuffer body like the same bytes as a string', async () => {
    const args = (body: BodyInit) => ({
      method: 'PUT',
      url: 'https://b.s3.amazonaws.com/k',
      headers: {},
      body,
    });
    const bytes = new TextEncoder().encode('hello');
    const fromBuffer = await signSigV4(args(bytes.slice().buffer), { ...creds, now } as never);
    const fromString = await signSigV4(args('hello'), { ...creds, now } as never);
    expect(fromBuffer['X-Amz-Content-Sha256']).toBe(fromString['X-Amz-Content-Sha256']);
    expect(fromBuffer['X-Amz-Content-Sha256']).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('applyAuth oauth1', () => {
  const base = { method: 'POST', url: 'https://api.example.com/r', body: undefined };

  it('signs with every optional field resolved', async () => {
    const seen: unknown[] = [];
    const { headers } = await applyAuth(
      {
        type: 'oauth1',
        oauth1: {
          consumerKey: 'ck',
          consumerSecret: 'cs',
          accessToken: 'at',
          accessTokenSecret: 'ats',
          signatureMethod: 'HMAC-SHA1',
          realm: 'Photos',
          nonce: 'n0',
          timestamp: '137131200',
        },
      } as never,
      {
        ...base,
        headers: {},
        resolveSecret: (v) => {
          seen.push(v);
          return String(v);
        },
      }
    );
    expect(headers.Authorization).toMatch(/^OAuth realm="Photos"/);
    expect(headers.Authorization).toContain('oauth_token="at"');
    expect(headers.Authorization).toContain('oauth_nonce="n0"');
    expect(headers.Authorization).toContain('oauth_timestamp="137131200"');
    expect(seen).toEqual(['cs', 'at', 'ats']);
  });

  it('folds repeated and empty form fields into the signature only for a form body', async () => {
    const oauth1 = { consumerKey: 'ck', consumerSecret: 'cs', nonce: 'n', timestamp: '1' };
    const sign = (headers: Record<string, string>, body: string) =>
      applyAuth({ type: 'oauth1', oauth1 } as never, { ...base, headers, body });
    const form = await sign(
      { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
      'a=1&a=2&b='
    );
    const json = await sign({ 'X-Other': 'x', 'content-type': 'application/json' }, 'a=1&a=2&b=');
    const none = await sign({}, 'a=1&a=2&b=');
    const otherForm = await sign(
      { 'content-type': 'application/x-www-form-urlencoded' },
      'a=2&a=1&b='
    );
    expect(json.headers.Authorization).toBe(none.headers.Authorization);
    expect(form.headers.Authorization).not.toBe(json.headers.Authorization);
    // Parameter order is normalised: the same multiset signs the same.
    expect(otherForm.headers.Authorization).toBe(form.headers.Authorization);
  });
});
