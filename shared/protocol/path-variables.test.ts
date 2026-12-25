import { describe, expect, it } from 'vitest';
import { applyPathVariables, pathVariableNames, syncPathVariableRows } from './path-variables';

const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });
const plain = (r: { value: string }) => r.value;

describe('pathVariableNames', () => {
  it('lists whole `:name` path segments in order, once each', () => {
    expect(pathVariableNames('https://api.test/users/:id/posts/:postId/:id')).toEqual([
      'id',
      'postId',
    ]);
  });

  it('ignores host:port, userinfo, query and fragment colons', () => {
    expect(
      pathVariableNames('http://u:p@localhost:8080/a/:x?q=:notpath&b=1:2#:frag/:nope')
    ).toEqual(['x']);
  });

  it('reads the path of a scheme-less {{baseUrl}} URL', () => {
    expect(pathVariableNames('{{baseUrl}}/users/:id')).toEqual(['id']);
    expect(pathVariableNames('{{host}}:8080/users/:id')).toEqual(['id']);
  });

  it('needs a whole segment: a bare `:`, `a:b` and `:{{x}}` are not variables', () => {
    expect(pathVariableNames('https://h/:/a:b/x:/:{{x}}/:ok')).toEqual(['ok']);
  });
});

describe('applyPathVariables', () => {
  it('substitutes enabled rows in the path only', () => {
    expect(
      applyPathVariables(
        'http://localhost:8080/users/:id?filter=:id#:id',
        [row('id', '42'), row('localhost', 'x'), row('8080', 'y')],
        { resolve: plain }
      )
    ).toBe('http://localhost:8080/users/42?filter=:id#:id');
  });

  it('percent-encodes values as one path segment', () => {
    expect(
      applyPathVariables('https://h/files/:name', [row('name', 'a b/c?d#e%f')], {
        resolve: plain,
      })
    ).toBe('https://h/files/a%20b%2Fc%3Fd%23e%25f');
  });

  it('keeps existing %XX escapes and pchar sub-delims', () => {
    expect(
      applyPathVariables('https://h/:v', [row('v', "a%20b;c=d:e@f!$&'()*+,é")], {
        resolve: plain,
      })
    ).toBe("https://h/a%20b;c=d:e@f!$&'()*+,%C3%A9");
  });

  it('with encode off only escapes the delimiters that would change the structure', () => {
    expect(
      applyPathVariables('https://h/:v', [row('v', 'a b/c?d#e')], {
        resolve: plain,
        encode: false,
      })
    ).toBe('https://h/a b%2Fc%3Fd%23e');
  });

  it('always escapes a backslash, which URL parsing would turn into a path separator', () => {
    for (const encode of [true, false]) {
      const url = applyPathVariables('https://h/a/:v/z', [row('v', 'x\\y')], {
        resolve: plain,
        encode,
      });
      expect(url).toBe('https://h/a/x%5Cy/z');
      expect(new URL(url).pathname).toBe('/a/x%5Cy/z');
    }
  });

  it('encodes an unpaired surrogate as U+FFFD instead of throwing, as URL parsing does', () => {
    const url = applyPathVariables('https://h/:v', [row('v', 'a\uD800b')], { resolve: plain });
    expect(url).toBe('https://h/a%EF%BF%BDb');
    expect(new URL(url).pathname).toBe(new URL('https://h/a\uD800b').pathname);
  });

  it('resolves {{vars}} in values before encoding', () => {
    const vars: Record<string, string> = { userId: 'u 1' };
    expect(
      applyPathVariables('https://h/users/:id', [row('id', '{{userId}}')], {
        resolve: (r) => r.value.replace(/\{\{(\w+)\}\}/g, (_, n: string) => vars[n] ?? ''),
      })
    ).toBe('https://h/users/u%201');
  });

  it('leaves a disabled row, an empty value and an unknown name literal', () => {
    expect(
      applyPathVariables(
        'https://h/:off/:empty/:unknown/:on',
        [row('off', '1', false), row('empty', ''), row('on', 'yes')],
        { resolve: plain }
      )
    ).toBe('https://h/:off/:empty/:unknown/yes');
  });

  it('replaces every occurrence of a repeated name; the last enabled row wins', () => {
    expect(
      applyPathVariables('https://h/:a/x/:a', [row('a', '1'), row('a', '2')], { resolve: plain })
    ).toBe('https://h/2/x/2');
  });

  it('does not touch a [v6]:port authority', () => {
    expect(
      applyPathVariables('http://[::1]:3000/:id', [row('id', '7'), row('1', 'x')], {
        resolve: plain,
      })
    ).toBe('http://[::1]:3000/7');
  });

  it('keeps tokens the host materializes later verbatim', () => {
    expect(
      applyPathVariables('https://h/:k', [row('k', 'a {{token}} b')], {
        resolve: plain,
        keepToken: (name) => name === 'token',
      })
    ).toBe('https://h/a%20{{token}}%20b');
  });

  it('escapes the tabs and line breaks a value brought in, which URL parsing drops', () => {
    const none = { resolve: () => '' };
    expect(applyPathVariables('https://h/a\nb?q=1\r\n2\t3', undefined, none)).toBe(
      'https://h/a%0Ab?q=1%0D%0A2%093'
    );
    // Layout around the URL, and the host part, are left to URL parsing.
    expect(applyPathVariables(' https://h\n/a?b\n', undefined, none)).toBe(' https://h\n/a?b\n');
    expect(applyPathVariables('https://h\n', undefined, none)).toBe('https://h\n');
    // A `{{name}}` left for later is not a value.
    expect(applyPathVariables('https://h/{{\tid\n}}?a\tb', undefined, none)).toBe(
      'https://h/{{\tid\n}}?a%09b'
    );
    expect(
      applyPathVariables('https://h/:id', [{ key: 'id', value: '' }], {
        resolve: () => 'a\nb',
        encode: false,
      })
    ).toBe('https://h/a%0Ab');
  });

  it('returns the URL unchanged when there are no rows', () => {
    expect(applyPathVariables('https://h/:id', [], { resolve: plain })).toBe('https://h/:id');
    expect(applyPathVariables('https://h/:id', undefined, { resolve: plain })).toBe(
      'https://h/:id'
    );
  });
});

describe('syncPathVariableRows', () => {
  let n = 0;
  const makeId = () => `id-${++n}`;

  it('adds new names, drops removed ones and keeps values for names that remain', () => {
    const current = [
      { id: 'a', key: 'id', value: '42', enabled: true, description: 'user id' },
      { id: 'b', key: 'gone', value: 'x', enabled: true },
    ];
    expect(syncPathVariableRows('https://h/users/:id/:postId', current, makeId)).toEqual([
      { id: 'a', key: 'id', value: '42', enabled: true, description: 'user id' },
      { id: 'id-1', key: 'postId', value: '', enabled: true },
    ]);
  });

  it('returns the same array when nothing changed (no store churn)', () => {
    const current = [{ id: 'a', key: 'id', value: '1', enabled: true }];
    expect(syncPathVariableRows('https://h/:id', current, makeId)).toBe(current);
    const empty: never[] = [];
    expect(syncPathVariableRows('https://h/x', empty, makeId)).toBe(empty);
  });
});
