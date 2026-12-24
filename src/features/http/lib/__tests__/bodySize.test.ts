import { describe, expect, it } from 'vitest';
import type { RequestBody } from '@/types';
import { bodySize } from '../bodySize';

const rows = [
  { id: '1', key: 'name', value: 'a b', enabled: true, type: 'text' as const },
  { id: '2', key: 'off', value: 'x', enabled: false, type: 'text' as const },
  { id: '3', key: 'city', value: 'Zürich', enabled: true, type: 'text' as const },
];
const size = (body: RequestBody) => bodySize(body);

describe('bodySize', () => {
  it('measures the body of the selected type, not text left from another one', () => {
    const raw = '{"left":"over"}';
    expect(size({ type: 'json', raw })).toBe(15);
    expect(size({ type: 'none', raw })).toBe(0);
    expect(size({ type: 'form-data', raw, formData: rows })).toBeUndefined();
    expect(size({ type: 'x-www-form-urlencoded', raw, formData: rows })).toBe(
      'name=a+b&city=Z%C3%BCrich'.length
    );
  });

  it('is 0 for a body whose content was never filled in', () => {
    for (const type of ['x-www-form-urlencoded', 'binary', 'json'] as const) {
      expect(size({ type })).toBe(0);
    }
  });

  it('counts the bytes behind the base64 of a binary body', () => {
    expect(size({ type: 'binary', raw: btoa('hello') })).toBe(5);
  });
});
