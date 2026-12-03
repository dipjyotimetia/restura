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
