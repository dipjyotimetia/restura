import { describe, expect, it } from 'vitest';
import { roundedNumberNote } from '../mcpNumberPrecision';

describe('roundedNumberNote', () => {
  it('names a whole number that cannot be sent exactly and what goes out', () => {
    expect(roundedNumberNote('9007199254740993')).toContain('it goes out as 9007199254740992');
    expect(roundedNumberNote('{"id": -12345678901234567891}')).toContain('-12345678901234567891');
  });

  it('says nothing for exact numbers, text and anything else', () => {
    for (const text of [
      '',
      '9007199254740991',
      '9007199254740992',
      '0.1',
      '1e30',
      '{"id": "9007199254740993", "note": "say \\"9007199254740993\\""}',
      '{{id}}',
    ]) {
      expect(roundedNumberNote(text), text).toBeNull();
    }
  });
});
