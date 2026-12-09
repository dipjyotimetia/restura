import { gzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  base64UrlEncode,
  type EncryptedEnvelopeV1,
  encryptEnvelope,
  exportRawKey,
  generateEnvelopeKey,
} from '../sync/crypto';
import type { Collection } from '../types';
import { downloadShareCollection, shareErrorForStatus } from './api';
import { createShareBundle, openShareBundle, SHARE_AAD, ShareError } from './bundle';
import { MAX_SHARE_CIPHERTEXT_BYTES, MAX_SHARE_DECOMPRESSED_BYTES } from './contract';
import { formatShareUrl, parseShareUrl, shareApiUrl } from './url';

function collection(): Collection {
  return {
    id: 'col-1',
    name: 'Shared API',
    items: [
      {
        id: 'req-1',
        name: 'Get user',
        type: 'request',
        request: {
          id: 'req-1',
          name: 'Get user',
          type: 'http',
          method: 'GET',
          url: 'https://api.example.com/users/1',
          headers: [],
          params: [],
          body: { type: 'none' },
          auth: { type: 'bearer', bearer: { token: 'super-secret-token' } },
        },
      },
    ],
  } as unknown as Collection;
}

async function sealRaw(payload: Uint8Array<ArrayBuffer>) {
  const key = await generateEnvelopeKey();
  const envelope = await encryptEnvelope(key, payload, SHARE_AAD);
  return { envelope, keyFragment: await exportRawKey(key) };
}

afterEach(() => vi.unstubAllGlobals());

describe('createShareBundle / openShareBundle', () => {
  it('round-trips a collection as redacted OpenCollection YAML', async () => {
    const { envelope, keyFragment, redactedCount } = await createShareBundle(collection());
    expect(envelope.v).toBe(1);
    expect(keyFragment).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(redactedCount).toBe(1);
    const yaml = await openShareBundle(envelope, keyFragment);
    expect(yaml).toContain('Shared API');
    expect(yaml).toContain('https://api.example.com/users/1');
    expect(yaml).not.toContain('super-secret-token');
    expect(JSON.stringify(envelope)).not.toContain('Shared API');
  });

  it('works without CompressionStream (fflate fallback)', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    vi.stubGlobal('DecompressionStream', undefined);
    const { envelope, keyFragment } = await createShareBundle(collection());
    expect(await openShareBundle(envelope, keyFragment)).toContain('Shared API');
  });

  it('uses a fresh key and IV every time', async () => {
    const a = await createShareBundle(collection());
    const b = await createShareBundle(collection());
    expect(a.keyFragment).not.toBe(b.keyFragment);
    expect(a.envelope.iv).not.toBe(b.envelope.iv);
  });

  it('refuses a tampered ciphertext', async () => {
    const { envelope, keyFragment } = await createShareBundle(collection());
    const flipped = envelope.ct[5] === 'A' ? 'B' : 'A';
    const tampered: EncryptedEnvelopeV1 = {
      ...envelope,
      ct: envelope.ct.slice(0, 5) + flipped + envelope.ct.slice(6),
    };
    await expect(openShareBundle(tampered, keyFragment)).rejects.toMatchObject({
      code: 'decrypt-failed',
    });
  });

  it('refuses the wrong key', async () => {
    const { envelope } = await createShareBundle(collection());
    const other = await exportRawKey(await generateEnvelopeKey());
    const attempt = openShareBundle(envelope, other);
    await expect(attempt).rejects.toBeInstanceOf(ShareError);
    await expect(attempt).rejects.toMatchObject({ code: 'decrypt-failed' });
  });

  it('refuses a malformed key', async () => {
    const { envelope } = await createShareBundle(collection());
    await expect(openShareBundle(envelope, 'short')).rejects.toMatchObject({ code: 'bad-key' });
  });

  it('refuses an envelope sealed under a different AAD', async () => {
    const key = await generateEnvelopeKey();
    const envelope = await encryptEnvelope(key, new Uint8Array([0, 65]), 'restura-sync-v1');
    await expect(openShareBundle(envelope, await exportRawKey(key))).rejects.toMatchObject({
      code: 'decrypt-failed',
    });
  });

  it('refuses an oversized ciphertext before decrypting', async () => {
    const huge: EncryptedEnvelopeV1 = {
      v: 1,
      alg: 'A256GCM',
      iv: base64UrlEncode(new Uint8Array(12)),
      ct: base64UrlEncode(new Uint8Array(MAX_SHARE_CIPHERTEXT_BYTES + 32)),
    };
    const key = await exportRawKey(await generateEnvelopeKey());
    await expect(openShareBundle(huge, key)).rejects.toMatchObject({ code: 'too-large' });
  });

  it('stops a zip bomb at the decompressed cap (native and fallback)', async () => {
    const bomb = gzipSync(new Uint8Array(MAX_SHARE_DECOMPRESSED_BYTES + 1024));
    const payload = new Uint8Array(bomb.length + 1);
    payload[0] = 1;
    payload.set(bomb, 1);
    const { envelope, keyFragment } = await sealRaw(payload);
    await expect(openShareBundle(envelope, keyFragment)).rejects.toMatchObject({
      code: 'too-large',
    });
    vi.stubGlobal('DecompressionStream', undefined);
    await expect(openShareBundle(envelope, keyFragment)).rejects.toMatchObject({
      code: 'too-large',
    });
  });

  it('reads an uncompressed payload (flag 0) and refuses an unknown flag', async () => {
    const text = new TextEncoder().encode('opencollection: 1.0.0\n');
    const raw = new Uint8Array(text.length + 1);
    raw.set(text, 1);
    const plain = await sealRaw(raw);
    expect(await openShareBundle(plain.envelope, plain.keyFragment)).toBe(
      'opencollection: 1.0.0\n'
    );
    raw[0] = 9;
    const unknown = await sealRaw(raw);
    await expect(openShareBundle(unknown.envelope, unknown.keyFragment)).rejects.toMatchObject({
      code: 'bad-payload',
    });
  });
});

describe('share URLs', () => {
  const id = 'AbCdEfGhIjKlMnOpQrStUv';
  const key = 'K'.repeat(43);

  it('formats the hash-router form and parses it back', () => {
    const url = formatShareUrl({ origin: 'https://restura.dev', id, key });
    expect(url).toMatchInlineSnapshot(
      `"https://restura.dev/#/s/AbCdEfGhIjKlMnOpQrStUv?k=KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK"`
    );
    expect(parseShareUrl(url)).toEqual({ origin: 'https://restura.dev', id, key });
  });

  it('accepts the path form /s/<id>#k=<key> only when pasted (allowPathForm)', () => {
    const pasted = `https://share.example.com:8443/s/${id}#k=${key}`;
    expect(parseShareUrl(pasted)).toBeNull();
    expect(parseShareUrl(pasted, { allowPathForm: true })).toEqual({
      origin: 'https://share.example.com:8443',
      id,
      key,
    });
  });

  it('carries a split API origin as a=, only when it differs from the app origin', () => {
    const split = formatShareUrl({
      origin: 'https://restura.dev',
      api: 'https://api.restura.dev',
      id,
      key,
    });
    expect(split).toMatchInlineSnapshot(
      `"https://restura.dev/#/s/AbCdEfGhIjKlMnOpQrStUv?a=https%3A%2F%2Fapi.restura.dev&k=KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK"`
    );
    expect(parseShareUrl(split)).toEqual({
      origin: 'https://restura.dev',
      api: 'https://api.restura.dev',
      id,
      key,
    });
    expect(shareApiUrl(parseShareUrl(split)!)).toBe(`https://api.restura.dev/api/share/${id}`);
    expect(
      formatShareUrl({ origin: 'https://restura.dev', api: 'https://restura.dev', id, key })
    ).not.toContain('a=');
  });

  it.each([
    ['http api', 'http://api.example.com'],
    ['private api', 'https://10.0.0.1'],
    ['loopback api', 'https://localhost'],
    ['api with path', 'https://api.example.com/x'],
    ['api with credentials', 'https://u:p@api.example.com'],
  ])('rejects a= that is a %s', (_label, api) => {
    expect(
      parseShareUrl(`https://restura.dev/#/s/${id}?a=${encodeURIComponent(api)}&k=${key}`)
    ).toBeNull();
  });

  it('allows http only for loopback self-host', () => {
    expect(parseShareUrl(`http://localhost:3000/#/s/${id}?k=${key}`)?.origin).toBe(
      'http://localhost:3000'
    );
    expect(parseShareUrl(`http://example.com/#/s/${id}?k=${key}`)).toBeNull();
  });

  it.each([
    'not a url',
    `ftp://example.com/#/s/${id}?k=${key}`,
    `https://user:pw@example.com/#/s/${id}?k=${key}`,
    `https://example.com/#/s/${id}`,
    `https://example.com/#/s/short?k=${key}`,
    `https://example.com/#/s/${id}?k=bad+key`,
    `https://example.com/#/s/${id}?k=${key}&k=${key}`,
    `https://example.com/#/s/${id}?k=${key}&x=1`,
    `https://example.com/s/${id}?k=${key}`,
    `https://example.com/other/s/${id}#k=${key}`,
    `https://example.com/#/x/${id}?k=${key}`,
  ])('rejects %s', (url) => {
    expect(parseShareUrl(url)).toBeNull();
  });

  it('builds the API URL without the key', () => {
    expect(shareApiUrl({ origin: 'https://restura.dev', id })).toMatchInlineSnapshot(
      `"https://restura.dev/api/share/AbCdEfGhIjKlMnOpQrStUv"`
    );
  });
});

describe('downloadShareCollection error typing', () => {
  const parts = {
    origin: 'https://share.example.com',
    id: 'AbCdEfGhIjKlMnOpQrStUv',
    key: 'K'.repeat(43),
  };

  it.each([
    [404, 'not-found'],
    [410, 'expired'],
    [501, 'not-enabled'],
  ])('maps a remote HTTP %s failure to %s', async (status, code) => {
    const fetchText = async () => {
      throw new Error(`Remote import failed with HTTP ${status}.`);
    };
    await expect(downloadShareCollection(parts, fetchText)).rejects.toMatchObject({ code });
  });

  it.each([
    ['not-found', 'not-found'],
    ['expired', 'expired'],
    ['not-enabled', 'not-enabled'],
  ])('maps a relayed error body with code %s', async (bodyCode, code) => {
    const fetchText = async () => JSON.stringify({ error: 'x', code: bodyCode });
    await expect(downloadShareCollection(parts, fetchText)).rejects.toMatchObject({ code });
  });

  it('gives the same message as a same-origin 410', async () => {
    const fetchText = async () => {
      throw new Error('Remote import failed with HTTP 410.');
    };
    await expect(downloadShareCollection(parts, fetchText)).rejects.toThrow(
      shareErrorForStatus(410)?.message ?? 'missing'
    );
  });
});
