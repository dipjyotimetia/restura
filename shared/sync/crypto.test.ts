import { describe, expect, it } from 'vitest';
import {
  base64UrlDecode,
  base64UrlEncode,
  decryptEnvelope,
  derivePassphraseKey,
  encryptEnvelope,
  exportRawKey,
  generateEnvelopeKey,
  importRawKey,
  MIN_PBKDF2_ITERATIONS,
  parseEnvelope,
  randomBytes,
  SyncCryptoError,
  serializeEnvelope,
} from './crypto';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const utf8 = (value: string) => new TextEncoder().encode(value);

describe('base64url', () => {
  it('round-trips arbitrary bytes without padding or +/ characters', () => {
    const bytes = new Uint8Array(256).map((_, i) => i);
    const encoded = base64UrlEncode(bytes);
    expect(encoded).not.toMatch(/[+/=]/);
    expect([...base64UrlDecode(encoded)]).toEqual([...bytes]);
    expect(base64UrlEncode(utf8('hi?>'))).toMatchInlineSnapshot(`"aGk_Pg"`);
  });

  it('rejects characters outside the url-safe alphabet', () => {
    expect(() => base64UrlDecode('ab+c')).toThrow(SyncCryptoError);
    expect(() => base64UrlDecode('abc=')).toThrow(SyncCryptoError);
    expect(() => base64UrlDecode('a')).toThrow(SyncCryptoError);
  });
});

describe('AES-256-GCM envelope', () => {
  it('round-trips through serialize/parse with a random key and AAD', async () => {
    const key = await generateEnvelopeKey();
    const envelope = await encryptEnvelope(key, utf8('collection yaml'), utf8('share:abc'));
    expect(envelope.v).toBe(1);
    expect(envelope.alg).toBe('A256GCM');
    const parsed = parseEnvelope(serializeEnvelope(envelope));
    expect(text(await decryptEnvelope(key, parsed, utf8('share:abc')))).toBe('collection yaml');
  });

  it('round-trips a key through raw export/import (the URL fragment form)', async () => {
    const key = await generateEnvelopeKey();
    const raw = await exportRawKey(key);
    expect(base64UrlDecode(raw)).toHaveLength(32);
    const envelope = await encryptEnvelope(key, utf8('x'));
    expect(text(await decryptEnvelope(await importRawKey(raw), envelope))).toBe('x');
    await expect(importRawKey(base64UrlEncode(randomBytes(16)))).rejects.toThrow(SyncCryptoError);
  });

  it('detects tampered ciphertext, wrong AAD and the wrong key', async () => {
    const key = await generateEnvelopeKey();
    const envelope = await encryptEnvelope(key, utf8('secret-free payload'), utf8('aad'));
    const ct = base64UrlDecode(envelope.ct);
    ct[0] = (ct[0] ?? 0) ^ 0xff;
    const tampered = { ...envelope, ct: base64UrlEncode(ct) };
    await expect(decryptEnvelope(key, tampered, utf8('aad'))).rejects.toMatchObject({
      code: 'decrypt-failed',
    });
    await expect(decryptEnvelope(key, envelope, utf8('other'))).rejects.toMatchObject({
      code: 'decrypt-failed',
    });
    await expect(
      decryptEnvelope(await generateEnvelopeKey(), envelope, utf8('aad'))
    ).rejects.toMatchObject({ code: 'decrypt-failed' });
  });

  it('rejects malformed envelopes strictly', () => {
    const good = {
      v: 1,
      alg: 'A256GCM',
      iv: base64UrlEncode(randomBytes(12)),
      ct: base64UrlEncode(randomBytes(20)),
    };
    const bad: unknown[] = [
      'not json',
      'null',
      '[]',
      JSON.stringify({ ...good, v: 2 }),
      JSON.stringify({ ...good, alg: 'A128GCM' }),
      JSON.stringify({ ...good, iv: base64UrlEncode(randomBytes(8)) }),
      JSON.stringify({ ...good, ct: '' }),
      JSON.stringify({ ...good, ct: 'AAAA' }),
      JSON.stringify({ ...good, ct: 'AA+A' }),
      JSON.stringify({ ...good, extra: true }),
    ];
    for (const input of bad) {
      expect(() => parseEnvelope(input as string), String(input)).toThrow(SyncCryptoError);
    }
    expect(parseEnvelope(JSON.stringify(good))).toEqual(good);
  });
});

describe('derivePassphraseKey', () => {
  it('derives the same key from the same passphrase and salt (NFKC-normalised)', async () => {
    const salt = randomBytes(16);
    const a = await derivePassphraseKey('ﬁle-pass', salt, { iterations: 1000, extractable: true });
    const b = await derivePassphraseKey('file-pass', salt, { iterations: 1000, extractable: true });
    expect(await exportRawKey(a)).toBe(await exportRawKey(b));
    const envelope = await encryptEnvelope(a, utf8('x'));
    expect(text(await decryptEnvelope(b, envelope))).toBe('x');
  });

  it('defaults to the OWASP floor', () => {
    expect(MIN_PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(600_000);
  });

  it('refuses non-positive iteration counts', async () => {
    await expect(derivePassphraseKey('p', randomBytes(16), { iterations: 0 })).rejects.toThrow(
      SyncCryptoError
    );
  });
});
