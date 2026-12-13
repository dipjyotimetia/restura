import { Sha256 } from '@aws-crypto/sha256-js';
import { HttpRequest } from '@smithy/protocol-http';
import { SignatureV4 } from '@smithy/signature-v4';
import { describe, expect, it, vi } from 'vitest';
import { signSigV4 } from './auth-signer';
import { grpcSigV4Metadata } from './grpc-sigv4';

const CRED = {
  accessKey: 'AKIDEXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  region: 'us-west-2',
  service: 'vpc-lattice-svcs',
};

describe('grpcSigV4Metadata (#1098)', () => {
  it('signs POST to the method path with UNSIGNED-PAYLOAD, as lowercase metadata', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T01:02:03Z'));
    try {
      const md = await grpcSigV4Metadata('https://svc.example.com/api/shop.v1.Shop/Get', CRED);
      expect(md['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
      expect(md['x-amz-date']).toBe('20261213T010203Z');
      expect(md.authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261213\/us-west-2\/vpc-lattice-svcs\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
      );
      // Same signature as the generic signer over the same request.
      const direct = await signSigV4(
        {
          method: 'POST',
          url: 'https://svc.example.com/api/shop.v1.Shop/Get',
          headers: {},
          body: undefined,
          unsignedPayload: true,
        },
        CRED
      );
      expect(md.authorization).toBe(direct.Authorization);
      // The path is part of the signature.
      const other = await grpcSigV4Metadata('https://svc.example.com/api/shop.v1.Shop/Put', CRED);
      expect(other.authorization).not.toBe(md.authorization);
    } finally {
      vi.useRealTimers();
    }
  });

  it('signs the given wire authority instead of URL.host', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T01:02:03Z'));
    try {
      const url = 'https://svc.example.com/a.B/C';
      const withPort = await grpcSigV4Metadata(url, CRED, 'svc.example.com:443');
      const direct = await signSigV4(
        {
          method: 'POST',
          url: 'https://svc.example.com:8443/a.B/C',
          headers: {},
          body: undefined,
          unsignedPayload: true,
          authority: 'svc.example.com:443',
        },
        CRED
      );
      expect(withPort.authorization).toBe(direct.Authorization);
      expect(withPort.authorization).not.toBe((await grpcSigV4Metadata(url, CRED)).authorization);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses incomplete credentials', async () => {
    await expect(grpcSigV4Metadata('https://h/a.B/C', { ...CRED, region: '' })).rejects.toThrow(
      /requires accessKey, secretKey, region, and service/
    );
  });
});

describe('grpcSigV4Metadata matches @smithy/signature-v4 (unsigned payload)', () => {
  it.each([
    ['default port', 'https://svc.example.com/shop.v1.Shop/Get'],
    ['explicit port and path prefix', 'https://svc.example.com:8443/rpc/shop.v1.Shop/Get'],
    ['h2c', 'http://127.0.0.1:50051/shop.v1.Shop/Get'],
  ])('%s', async (_label, methodUrl) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T01:02:03Z'));
    try {
      const url = new URL(methodUrl);
      const signer = new SignatureV4({
        credentials: { accessKeyId: CRED.accessKey, secretAccessKey: CRED.secretKey },
        region: CRED.region,
        service: CRED.service,
        sha256: Sha256,
      });
      const signed = await signer.sign(
        new HttpRequest({
          method: 'POST',
          protocol: url.protocol,
          hostname: url.hostname,
          ...(url.port ? { port: Number(url.port) } : {}),
          path: url.pathname,
          headers: { host: url.host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' },
        })
      );
      const md = await grpcSigV4Metadata(methodUrl, CRED);
      expect(md.authorization).toBe(signed.headers.authorization);
    } finally {
      vi.useRealTimers();
    }
  });
});
