import { describe, expect, it } from 'vitest';
import { formatQuery, hasComments } from '../formatter';

describe('formatQuery with comments (G-11)', () => {
  it('leaves a document with # comments untouched instead of deleting them', () => {
    const q = '# keep me\nquery Q {   a # trailing\n b }';
    expect(hasComments(q)).toBe(true);
    expect(formatQuery(q)).toBe(q);
  });

  it('does not treat # inside a string as a comment, and still formats', () => {
    const q = 'query Q { a(x: "#no") }';
    expect(hasComments(q)).toBe(false);
    expect(formatQuery(q)).toContain('a(x: "#no")');
    expect(formatQuery(q)).toContain('\n');
  });
});
