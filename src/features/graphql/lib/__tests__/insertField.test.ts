import { describe, expect, it } from 'vitest';
import { insertFieldIntoSelection } from '../insertField';

describe('insertFieldIntoSelection (G-11)', () => {
  it('inserts inside the innermost selection set, not after the closing brace', () => {
    const out = insertFieldIntoSelection('query {\n  user {\n    id\n  }\n}', 'name');
    expect(out).toBe('query {\n  user {\n    id\n    name\n  }\n}');
  });

  it('handles inline selection sets', () => {
    expect(insertFieldIntoSelection('{ user { id } }', 'name')).toBe('{ user { id name } }');
  });

  it('ignores braces in comments and strings', () => {
    const q = '# }\nquery { a(x: "}") {\n  b\n  } }';
    const out = insertFieldIntoSelection(q, 'c') as string;
    expect(out).toContain('  b\n  c\n  }');
  });

  it('refuses when there is no selection set', () => {
    expect(insertFieldIntoSelection('query Q', 'x')).toBeNull();
    expect(insertFieldIntoSelection('', 'x')).toBeNull();
  });
});

describe('insertFieldIntoSelection edge cases', () => {
  it('skips block strings, including an unterminated one', () => {
    const q = '{ a(x: """ } { """) { b } }';
    expect(insertFieldIntoSelection(q, 'c')).toBe('{ a(x: """ } { """) { b c } }');
    // Unterminated block string swallows the rest of the document.
    expect(insertFieldIntoSelection('{ a } """ {', 'c')).toBe('{ a c } """ {');
  });

  it('handles escaped quotes and strings ended by a newline', () => {
    expect(insertFieldIntoSelection('{ a(x: "q\\"}") { b } }', 'c')).toBe(
      '{ a(x: "q\\"}") { b c } }'
    );
    expect(insertFieldIntoSelection('{ a(x: "oops\n) { b } }', 'c')).toBe(
      '{ a(x: "oops\n) { b c } }'
    );
  });

  it('ignores braces inside argument lists and tolerates a stray closing paren', () => {
    expect(insertFieldIntoSelection(') { a(i: {k: 1}) { b } }', 'c')).toBe(
      ') { a(i: {k: 1}) { b c } }'
    );
  });

  it('ignores a stray closing brace and CR-terminated comments', () => {
    expect(insertFieldIntoSelection('} { a }', 'c')).toBe('} { a c }');
    expect(insertFieldIntoSelection('# }\r{ a }', 'c')).toBe('# }\r{ a c }');
  });

  it('fills an empty inline selection set', () => {
    expect(insertFieldIntoSelection('{}', 'x')).toBe('{ x }');
  });

  it('uses a default indent when the multi-line body has no field', () => {
    expect(insertFieldIntoSelection('{\n}', 'x')).toBe('{\n  x\n}');
    expect(insertFieldIntoSelection('  {\n    a\n  }', 'x')).toBe('  {\n    a\n    x\n  }');
  });

  it('picks the last innermost set among siblings', () => {
    expect(insertFieldIntoSelection('{ a { b } c { d } }', 'x')).toBe('{ a { b } c { d x } }');
  });
});
