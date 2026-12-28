import { describe, expect, it } from 'vitest';
import { formatBytes, formatTime, keyValuePairsToRecord } from '../utils';

describe('formatBytes', () => {
  it('returns "0 B" for 0', () => {
    expect(formatBytes(0)).toBe('0 B');
  });
  it('formats bytes', () => {
    expect(formatBytes(512)).toBe('512 B');
  });
  it('formats kilobytes', () => {
    expect(formatBytes(1024)).toBe('1 KB');
  });
  it('formats megabytes', () => {
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
  });
});

describe('formatTime', () => {
  it('shows ms for values < 1000', () => {
    expect(formatTime(450)).toBe('450ms');
  });
  it('shows seconds for values >= 1000', () => {
    expect(formatTime(1500)).toBe('1.50s');
  });
});

describe('keyValuePairsToRecord', () => {
  it('converts enabled pairs to a record', () => {
    const items = [
      { key: 'X-Foo', value: 'bar', enabled: true },
      { key: 'X-Skip', value: 'v', enabled: false },
      { key: '', value: 'empty-key', enabled: true },
    ];
    expect(keyValuePairsToRecord(items)).toEqual({ 'X-Foo': 'bar' });
  });

  it('returns empty record for empty array', () => {
    expect(keyValuePairsToRecord([])).toEqual({});
  });

  it('trims whitespace from keys', () => {
    const items = [{ key: '  X-Key  ', value: 'v', enabled: true }];
    expect(keyValuePairsToRecord(items)).toEqual({ 'X-Key': 'v' });
  });
});
