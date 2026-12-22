import { afterEach, describe, expect, it, vi } from 'vitest';
import { bytesToBase64 } from '../base64';

const sample = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 31) % 256);
const expected = Buffer.from(sample).toString('base64');

describe('bytesToBase64', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('matches in every runtime path', () => {
    expect(bytesToBase64(sample)).toBe(expected);

    const withNative = Object.assign(new Uint8Array(sample), { toBase64: () => 'native' });
    expect(bytesToBase64(withNative)).toBe('native');

    vi.stubGlobal('Buffer', undefined);
    expect(bytesToBase64(sample)).toBe(expected);
  });

  it('encodes only the view, not the buffer behind it', () => {
    const view = sample.subarray(5, 9);
    expect(bytesToBase64(view)).toBe(btoa(String.fromCharCode(...view)));
    expect(bytesToBase64(new Uint8Array())).toBe('');
  });
});
