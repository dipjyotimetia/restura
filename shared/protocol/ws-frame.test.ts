import { describe, expect, it } from 'vitest';
import { parseHexBytes, WS_MAX_FRAME_BYTES } from './ws-frame';

describe('parseHexBytes', () => {
  it.each([
    ['48 65 6C 6c 6f', [0x48, 0x65, 0x6c, 0x6c, 0x6f]],
    ['0x48 0X65', [0x48, 0x65]],
    ['0x48656c6c6f', [0x48, 0x65, 0x6c, 0x6c, 0x6f]],
    ['  01\n02\t03 ', [0x01, 0x02, 0x03]],
    ['', []],
  ])('accepts %j', (input, expected) => {
    expect(Array.from(parseHexBytes(input))).toEqual(expected);
  });

  it.each(['zz', '123', '4 8', 'f', '0x4', '0x', '48 zz'])('rejects %j', (input) => {
    expect(() => parseHexBytes(input)).toThrow(/Invalid hex token/);
  });
});

describe('WS_MAX_FRAME_BYTES', () => {
  it('is 1 MiB, the cap every backend closes with 1009 above', () => {
    expect(WS_MAX_FRAME_BYTES).toBe(1024 * 1024);
  });
});
