import { describe, expect, it } from 'vitest';
import {
  encryptEnvelope,
  exportRawKey,
  generateEnvelopeKey,
  serializeEnvelope,
} from '../sync/crypto';
import { downloadShareCollection, openShareResponse, toShareError } from './api';
import { openShareBundle, SHARE_AAD, ShareError } from './bundle';
import { MAX_SHARE_DECOMPRESSED_BYTES } from './contract';
import { isAllowedShareApiOrigin, isAllowedShareOrigin, parseShareUrl } from './url';

const ID = 'A'.repeat(22);
const KEY = 'k'.repeat(43);

async function sealed(payload: Uint8Array) {
  const key = await generateEnvelopeKey();
  const envelope = await encryptEnvelope(key, payload as Uint8Array<ArrayBuffer>, SHARE_AAD);
  return { envelope, key: await exportRawKey(key) };
}

describe('toShareError', () => {
  it('passes a ShareError through unchanged', () => {
    const original = new ShareError('bad-key', 'x');
    expect(toShareError(original)).toBe(original);
  });

  it('maps an HTTP status in the message back to the typed error', () => {
    expect(toShareError(new Error('Download failed: HTTP 404.'))).toMatchObject({
      code: 'not-found',
    });
    expect(toShareError(new Error('HTTP 501'))).toMatchObject({ code: 'not-enabled' });
  });

  it('falls back to a network error with the original message', () => {
    expect(toShareError(new Error('HTTP 500 upstream'))).toMatchObject({
      code: 'network',
      message: 'HTTP 500 upstream',
    });
    expect(toShareError('offline')).toMatchObject({ code: 'network', message: 'offline' });
    expect(toShareError(new Error(''))).toMatchObject({
      code: 'network',
      message: 'Could not download the share.',
    });
  });
});

describe('openShareResponse', () => {
  it('turns a relayed error body into the matching share error', async () => {
    await expect(
      openShareResponse(JSON.stringify({ error: 'gone', code: 'expired' }), KEY)
    ).rejects.toMatchObject({ code: 'expired' });
  });

  it('treats an unknown relayed code as a bad envelope', async () => {
    await expect(
      openShareResponse(JSON.stringify({ error: 'x', code: 'teapot' }), KEY)
    ).rejects.toMatchObject({ code: 'bad-envelope' });
  });

  it('reports non-JSON and JSON-null bodies as bad envelopes', async () => {
    await expect(openShareResponse('<html>', KEY)).rejects.toMatchObject({ code: 'bad-envelope' });
    await expect(openShareResponse('null', KEY)).rejects.toMatchObject({ code: 'bad-envelope' });
  });

  it('decrypts a valid envelope body', async () => {
    const { envelope, key } = await sealed(new Uint8Array([0, ...new TextEncoder().encode('hi')]));
    expect(await openShareResponse(serializeEnvelope(envelope), key)).toBe('hi');
  });

  it('downloadShareCollection maps a fetch failure through toShareError', async () => {
    await expect(
      downloadShareCollection({ origin: 'https://app.example', id: ID, key: KEY }, async () => {
        throw new Error('HTTP 410');
      })
    ).rejects.toMatchObject({ code: 'expired' });
  });
});

describe('openShareBundle payload edge cases', () => {
  it('refuses a stored payload that is not UTF-8', async () => {
    const { envelope, key } = await sealed(new Uint8Array([0, 0xff, 0xfe, 0xfd]));
    await expect(openShareBundle(envelope, key)).rejects.toMatchObject({
      code: 'bad-payload',
      message: 'Shared collection is not UTF-8 text.',
    });
  });

  it('refuses a stored payload over the decompressed cap', async () => {
    const payload = new Uint8Array(MAX_SHARE_DECOMPRESSED_BYTES + 2);
    const { envelope, key } = await sealed(payload);
    await expect(openShareBundle(envelope, key)).rejects.toMatchObject({ code: 'too-large' });
  });

  it('refuses a gzip flag with corrupt data', async () => {
    const { envelope, key } = await sealed(new Uint8Array([1, 1, 2, 3, 4, 5, 6, 7, 8]));
    await expect(openShareBundle(envelope, key)).rejects.toMatchObject({ code: 'bad-payload' });
  });

  it('reports a structurally broken envelope as bad-envelope', async () => {
    const { envelope, key } = await sealed(new Uint8Array([0, 65]));
    await expect(
      openShareBundle({ ...envelope, iv: 'short' } as typeof envelope, key)
    ).rejects.toBeInstanceOf(ShareError);
  });
});

describe('share URL edge cases', () => {
  it('refuses origins with credentials, paths, bad syntax or plain http to a public host', () => {
    expect(isAllowedShareOrigin('https://u:p@app.example')).toBe(false);
    expect(isAllowedShareOrigin('https://app.example/path')).toBe(false);
    expect(isAllowedShareOrigin('not a url')).toBe(false);
    expect(isAllowedShareOrigin('http://app.example')).toBe(false);
    expect(isAllowedShareOrigin('http://localhost:3000')).toBe(true);
  });

  it('refuses split API origins that are not public https origins', () => {
    expect(isAllowedShareApiOrigin('nope')).toBe(false);
    expect(isAllowedShareApiOrigin('https://u@api.example')).toBe(false);
    expect(isAllowedShareApiOrigin('http://api.example')).toBe(false);
    expect(isAllowedShareApiOrigin('https://127.0.0.1')).toBe(false);
    expect(isAllowedShareApiOrigin('https://api.example')).toBe(true);
  });

  it('rejects malformed inputs', () => {
    expect(parseShareUrl(42 as unknown as string)).toBeNull();
    expect(parseShareUrl(`https://a.example/#/s/${ID}?k=${KEY}`.padEnd(4097, 'x'))).toBeNull();
    expect(parseShareUrl('::not a url::')).toBeNull();
    expect(parseShareUrl(`https://u:p@a.example/#/s/${ID}?k=${KEY}`)).toBeNull();
  });

  it('rejects hash-router links without a query, with extra segments, or duplicate params', () => {
    expect(parseShareUrl(`https://a.example/#/s/${ID}`)).toBeNull();
    expect(parseShareUrl(`https://a.example/#/s/${ID}/x?k=${KEY}`)).toBeNull();
    expect(parseShareUrl(`https://a.example/#/s/${ID}?k=${KEY}&k=${KEY}`)).toBeNull();
    expect(parseShareUrl(`https://a.example/#/s/${ID}?k=${KEY}&z=1`)).toBeNull();
  });

  it('rejects path-form links with unknown params or a bad split API origin', () => {
    expect(
      parseShareUrl(`https://a.example/s/${ID}#k=${KEY}&x=1`, { allowPathForm: true })
    ).toBeNull();
    expect(
      parseShareUrl(`https://a.example/s/${ID}#a=http://api.example&k=${KEY}`, {
        allowPathForm: true,
      })
    ).toBeNull();
    expect(parseShareUrl(`https://a.example/s/${ID}#k=${KEY}`, { allowPathForm: true })).toEqual({
      origin: 'https://a.example',
      id: ID,
      key: KEY,
    });
  });
});
