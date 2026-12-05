import { describe, expect, it } from 'vitest';
import { isBinaryContentType } from './binary';

describe('isBinaryContentType', () => {
  it('treats AWS JSON protocol content types as text', () => {
    expect(isBinaryContentType('application/x-amz-json-1.0')).toBe(false);
    expect(isBinaryContentType('application/x-amz-json-1.1; charset=utf-8')).toBe(false);
  });

  it('still treats real binary types as binary', () => {
    expect(isBinaryContentType('application/octet-stream')).toBe(true);
    expect(isBinaryContentType('image/png')).toBe(true);
    expect(isBinaryContentType('application/x-amz-cbor-1.1')).toBe(true);
  });
});
