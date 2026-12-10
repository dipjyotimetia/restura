import { describe, expect, it } from 'vitest';
import { presignSigV4Url } from './auth-signer';

// AWS documented example: "Authenticating Requests: Using Query Parameters
// (AWS Signature Version 4)", Amazon S3 API reference.
const creds = {
  accessKey: 'AKIAIOSFODNN7EXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  service: 's3',
};

describe('presignSigV4Url', () => {
  it('matches the AWS S3 query-string example vector', async () => {
    const url = await presignSigV4Url(
      { method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt' },
      creds,
      { expiresIn: 86400, now: new Date('2013-05-24T00:00:00Z') }
    );
    expect(url).toMatchInlineSnapshot(
      `"https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"`
    );
  });

  it('refuses expiries beyond 7 days or below 1 second', async () => {
    const args = { method: 'GET', url: 'https://b.s3.amazonaws.com/k' };
    await expect(presignSigV4Url(args, creds, { expiresIn: 604801 })).rejects.toThrow(/7 days/);
    await expect(presignSigV4Url(args, creds, { expiresIn: 0 })).rejects.toThrow(/7 days/);
  });

  it('signs the session token into the query and keeps existing params', async () => {
    const url = new URL(
      await presignSigV4Url(
        { method: 'PUT', url: 'https://b.s3.amazonaws.com/a%20b?x-id=PutObject' },
        { ...creds, sessionToken: 'tok/en' },
        { expiresIn: 60, now: new Date('2013-05-24T00:00:00Z') }
      )
    );
    expect(url.searchParams.get('X-Amz-Security-Token')).toBe('tok/en');
    expect(url.searchParams.get('x-id')).toBe('PutObject');
    expect(url.pathname).toBe('/a%20b');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });
});
