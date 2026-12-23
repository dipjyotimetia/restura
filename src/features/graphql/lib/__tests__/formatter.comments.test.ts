import { describe, expect, it } from 'vitest';
import { formatQuery, hasComments, isValidSyntax, minifyQuery } from '../formatter';

describe('hasComments string-aware scan', () => {
  it('ignores # inside block strings and finds one after them', () => {
    expect(hasComments('{ a(x: """ # no """) }')).toBe(false);
    expect(hasComments('{ a(x: """ # no """) } # yes')).toBe(true);
  });

  it('treats an unterminated block string as running to the end', () => {
    expect(hasComments('{ a(x: """ # still string')).toBe(false);
  });

  it('honours escaped quotes and newline-terminated strings', () => {
    expect(hasComments('{ a(x: "q\\" # no") }')).toBe(false);
    expect(hasComments('{ a(x: "unterminated\n# real comment\n) }')).toBe(true);
  });
});

describe('formatter helpers on degenerate input', () => {
  it('formatQuery returns blank and unparseable input unchanged', () => {
    expect(formatQuery('  ')).toBe('  ');
    expect(formatQuery('{ a(')).toBe('{ a(');
  });

  it('minifyQuery collapses whitespace, and returns blank/invalid input unchanged', () => {
    expect(minifyQuery('query Q {\n  a(x: 1) { b }\n}')).toBe('query Q{a(x:1){b}}');
    expect(minifyQuery('')).toBe('');
    expect(minifyQuery('{ a(')).toBe('{ a(');
  });

  it('isValidSyntax accepts blank, valid and rejects broken documents', () => {
    expect(isValidSyntax('')).toBe(true);
    expect(isValidSyntax('{ a }')).toBe(true);
    expect(isValidSyntax('{ a')).toBe(false);
  });
});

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

describe('minifyQuery strings', () => {
  it('keeps the text of string arguments', () => {
    expect(minifyQuery('{ a(x: "b  , c { d }") }')).toBe('{a(x:"b  , c { d }")}');
  });
});
