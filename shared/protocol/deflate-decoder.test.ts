// @vitest-environment node
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createDeflateDecoder } from './deflate-decoder';

const big = Buffer.from(
  Array.from({ length: 200_000 }, (_, i) => `row ${i} ${(i * 7919) % 104729}\n`).join('')
);

function chunks(data: Buffer, size: number): Buffer[] {
  const out: Buffer[] = [];
  for (let i = 0; i < data.length; i += size) out.push(data.subarray(i, i + size));
  return out;
}

async function decode(parts: Buffer[]): Promise<Buffer> {
  const decoder = createDeflateDecoder();
  const [out] = await Promise.all([buffer(decoder), pipeline(Readable.from(parts), decoder)]);
  return out;
}

describe('createDeflateDecoder', () => {
  it.each([
    ['zlib-wrapped', deflateSync],
    ['raw', deflateRawSync],
  ] as const)(
    'decodes a %s body, also when it arrives a byte or a page at a time',
    async (_n, c) => {
      const small = Buffer.from('{"hello":"wörld"}');
      expect(await decode([c(small)])).toEqual(small);
      expect(await decode(chunks(c(small), 1))).toEqual(small);
      expect((await decode(chunks(c(big), 4096))).equals(big)).toBe(true);
    }
  );

  it('passes an empty body through', async () => {
    expect(await decode([])).toHaveLength(0);
  });

  it.each([
    ['garbage', Buffer.from('not compressed at all')],
    ['a truncated body', deflateSync(big).subarray(0, 100)],
    ['one stray byte', Buffer.from([0x78])],
  ])('rejects %s instead of hanging', async (_name, bytes) => {
    await expect(decode([bytes])).rejects.toThrow();
  });
});
