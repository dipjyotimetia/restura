import { describe, expect, it } from 'vitest';
import { detectUnredactedSecrets } from '../redaction';
import { redactToolUrl, redactUrlForAi } from '../url-redaction';

const JWT =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

describe('redactUrlForAi', () => {
  it('masks a signed S3 URL query entirely', () => {
    const out = redactUrlForAi(
      'https://bucket.s3.amazonaws.com/key.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAABCDEFGHIJKLMNOP%2F2026&X-Amz-Signature=abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789'
    );
    expect(out).toBe(
      'https://bucket.s3.amazonaws.com/key.png?X-Amz-Algorithm=[REDACTED]&X-Amz-Credential=[REDACTED]&X-Amz-Signature=[REDACTED]'
    );
  });

  it('strips userinfo', () => {
    expect(redactUrlForAi('https://user:pass@host.test/a')).toBe('https://host.test/a');
    expect(redactUrlForAi('{{BASE}}//alice:s3cret@host.test/a')).not.toMatch(/alice|s3cret/);
  });

  it('drops the fragment', () => {
    expect(redactUrlForAi('https://h.test/cb#access_token=abc&x=1')).toBe('https://h.test/cb');
  });

  it('masks query values but keeps keys', () => {
    expect(redactUrlForAi('https://h.test/a?api_key=k123&page=2')).toBe(
      'https://h.test/a?api_key=[REDACTED]&page=[REDACTED]'
    );
  });

  it('masks JWT-shaped, long hex and random token path segments', () => {
    expect(redactUrlForAi(`https://h.test/v1/${JWT}/x`)).toBe('https://h.test/v1/[REDACTED]/x');
    expect(redactUrlForAi(`https://h.test/h/${'a1'.repeat(16)}`)).toBe(
      'https://h.test/h/[REDACTED]'
    );
    expect(redactUrlForAi('https://h.test/r/k8Jd92LsPq0Zx7VbN3mTq1Wc5Yh/x')).toBe(
      'https://h.test/r/[REDACTED]/x'
    );
  });

  it('keeps ordinary paths, templates and UUIDs (unless asked)', () => {
    const uuid = '123e4567-e89b-12d3-a456-426614174000';
    expect(redactUrlForAi('{{baseUrl}}/api/v2/users/42/orders')).toBe(
      '{{baseUrl}}/api/v2/users/42/orders'
    );
    expect(redactUrlForAi(`https://h.test/u/${uuid}`)).toContain(uuid);
    expect(redactUrlForAi(`https://h.test/u/${uuid}`, { maskUuids: true })).not.toContain(uuid);
    expect(
      redactUrlForAi('https://h.test/internationalization-and-localization/settings')
    ).toContain('internationalization-and-localization');
  });

  it('output of the dangerous cases passes the proxy secret guard', () => {
    const out = redactUrlForAi(
      `https://u:p@h.test/${JWT}?token=abc12345678&api_key=zzz#access_token=t`
    );
    expect(detectUnredactedSecrets(out)).toBe(false);
  });
});

describe('redactToolUrl', () => {
  it('omits unparseable URLs entirely', () => {
    expect(redactToolUrl('{{BASE_URL}}//a:b@h.test/o?token=x#f')).toBe('[REDACTED INVALID URL]');
  });
  it('redacts parseable URLs', () => {
    expect(redactToolUrl('https://u:p@h.test/o?token=x#f')).toBe(
      'https://h.test/o?token=[REDACTED]'
    );
  });
});

describe('redactUrlForAi — userinfo edge cases', () => {
  it('strips userinfo after a templated scheme, leading space or no scheme', () => {
    expect(redactUrlForAi('{{scheme}}://alice:pw@host.test/a')).not.toMatch(/alice|pw@/);
    expect(redactUrlForAi('  https://alice:pw@host.test/a')).toBe('https://host.test/a');
    expect(redactUrlForAi('alice:pw@{{host}}/v1')).toBe('{{host}}/v1');
  });

  it('strips a password that holds an unencoded # or ?', () => {
    const out = redactUrlForAi('https://alice:p#ss?w@host.test/a');
    expect(out).toBe('https://host.test/a');
  });

  it('leaves an @ in the path alone', () => {
    expect(redactUrlForAi('https://host.test/users/a@b.test')).toBe(
      'https://host.test/users/a@b.test'
    );
  });
});
