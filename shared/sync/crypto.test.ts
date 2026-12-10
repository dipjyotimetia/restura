import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertKdfParams,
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

  it('rejects non-canonical encodings (non-zero trailing bits)', async () => {
    expect([...base64UrlDecode('AA')]).toEqual([0]);
    expect(() => base64UrlDecode('AB')).toThrow(SyncCryptoError);
    expect(() => base64UrlDecode('AAB')).toThrow(SyncCryptoError);
    const raw = await exportRawKey(await generateEnvelopeKey());
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(raw.at(-1) as string);
    const flipped = raw.slice(0, -1) + alphabet[last ^ 1];
    await expect(importRawKey(flipped)).rejects.toMatchObject({ code: 'bad-base64url' });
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
    const envelope = await encryptEnvelope(key, utf8('x'), 'share:abc');
    expect(text(await decryptEnvelope(await importRawKey(raw), envelope, 'share:abc'))).toBe('x');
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

  it('requires a non-empty caller AAD on both sides', async () => {
    const key = await generateEnvelopeKey();
    for (const aad of [undefined, '', new Uint8Array(0), 42]) {
      await expect(
        encryptEnvelope(key, utf8('x'), aad as unknown as string),
        String(aad)
      ).rejects.toMatchObject({ code: 'bad-envelope' });
    }
    const envelope = await encryptEnvelope(key, utf8('x'), utf8('aad'));
    await expect(decryptEnvelope(key, envelope, '')).rejects.toMatchObject({
      code: 'bad-envelope',
    });
    expect(text(await decryptEnvelope(key, envelope, 'aad'))).toBe('x');
  });

  it('binds the envelope header into the authenticated data', async () => {
    const key = await generateEnvelopeKey();
    const envelope = await encryptEnvelope(key, utf8('payload'), 'share:abc');
    const decryptWith = (aad: string) =>
      crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64UrlDecode(envelope.iv), additionalData: utf8(aad) },
        key,
        base64UrlDecode(envelope.ct)
      );
    await expect(decryptWith('share:abc')).rejects.toThrow();
    expect(text(new Uint8Array(await decryptWith('restura-envelope:v1:A256GCM:share:abc')))).toBe(
      'payload'
    );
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
    const a = await derivePassphraseKey('ﬁle-pass', salt, { extractable: true });
    const b = await derivePassphraseKey('file-pass', salt, { extractable: true });
    expect(await exportRawKey(a)).toBe(await exportRawKey(b));
    const envelope = await encryptEnvelope(a, utf8('x'), 'aad');
    expect(text(await decryptEnvelope(b, envelope, 'aad'))).toBe('x');
  });

  it('defaults to the OWASP floor', () => {
    expect(MIN_PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(600_000);
  });

  it('refuses iteration counts and salts outside the accepted range', async () => {
    for (const iterations of [0, 1000, MIN_PBKDF2_ITERATIONS - 1, 10_000_001, 600_000.5]) {
      await expect(
        derivePassphraseKey('p', randomBytes(16), { iterations }),
        String(iterations)
      ).rejects.toMatchObject({ code: 'bad-kdf-params' });
    }
    await expect(derivePassphraseKey('p', randomBytes(15))).rejects.toMatchObject({
      code: 'bad-kdf-params',
    });
  });
});

describe('assertKdfParams', () => {
  it('accepts the floor, the ceiling and a 16-byte salt', () => {
    expect(() =>
      assertKdfParams({ iterations: MIN_PBKDF2_ITERATIONS, salt: randomBytes(16) })
    ).not.toThrow();
    expect(() => assertKdfParams({ iterations: 10_000_000, salt: randomBytes(32) })).not.toThrow();
  });

  it('rejects out-of-range iterations and short salts', () => {
    const bad = [
      { iterations: MIN_PBKDF2_ITERATIONS - 1, salt: randomBytes(16) },
      { iterations: 10_000_001, salt: randomBytes(16) },
      { iterations: Number.NaN, salt: randomBytes(16) },
      { iterations: MIN_PBKDF2_ITERATIONS, salt: randomBytes(8) },
    ];
    for (const params of bad) {
      expect(() => assertKdfParams(params), String(params.iterations)).toThrow(
        expect.objectContaining({ code: 'bad-kdf-params' })
      );
    }
  });
});

describe('WebCrypto availability', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports crypto-unavailable from randomBytes and decryptEnvelope', async () => {
    const key = await generateEnvelopeKey();
    const envelope = await encryptEnvelope(key, utf8('x'), 'aad');
    vi.stubGlobal('crypto', undefined);
    expect(() => randomBytes(4)).toThrow(expect.objectContaining({ code: 'crypto-unavailable' }));
    await expect(decryptEnvelope(key, envelope, 'aad')).rejects.toMatchObject({
      code: 'crypto-unavailable',
    });
  });
});
