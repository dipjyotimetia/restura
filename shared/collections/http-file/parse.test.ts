import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { httpFileToCollection } from './convert';
import { parseHttpFile } from './parse';
import { httpFileBlock } from './plan';

const first = (source: string) => {
  const doc = parseHttpFile(source);
  const request = doc.requests[0];
  if (!request) throw new Error('no request');
  return request;
};
/** What each issue is, through the collection step too. */
const issues = (source: string) => {
  const doc = parseHttpFile(source);
  const { plans } = httpFileToCollection(doc, { name: 'x' });
  return [...doc.issues, ...plans.flatMap((plan) => plan.issues)].map(
    ({ effect, kind, line }) => `${effect} ${kind} ${line}`
  );
};
const wire = (source: string) => {
  const { collection, plans } = httpFileToCollection(parseHttpFile(source), { name: 'x' });
  const request = collection.items[0]?.request;
  if (request?.type !== 'http') throw new Error('no request');
  return { ...request, blocked: plans[0] && httpFileBlock(plans[0]) };
};

describe('requests and their lines', () => {
  it('reads names, methods and line ranges', () => {
    const doc = parseHttpFile(
      [
        '@host = https://a.test',
        '',
        'GET {{host}}/one HTTP/1.1',
        '',
        '#### Two words',
        '// @name second',
        'M-SEARCH {{host}}/two',
        'Accept: */*',
        '',
        '###',
        'https://a.test/three',
      ].join('\r\n')
    );
    expect(doc.requests.map((r) => [r.name, r.refName, r.method, r.url, r.lines])).toEqual([
      ['Request 1', undefined, 'GET', '{{host}}/one', { start: 1, request: 3, end: 4 }],
      ['second', 'second', 'M-SEARCH', '{{host}}/two', { start: 5, request: 7, end: 9 }],
      ['Request 3', undefined, 'GET', 'https://a.test/three', { start: 10, request: 11, end: 11 }],
    ]);
    expect(doc.variables).toEqual([{ name: 'host', value: 'https://a.test', line: 1 }]);
  });

  it('uses a name with a space as a title only', () => {
    expect(first('# @name Get user\nGET https://a.test')).toMatchObject({ name: 'Get user' });
    expect(first('# @name Get user\nGET https://a.test').refName).toBeUndefined();
  });

  it('reads a byte order mark and an address over several lines', () => {
    expect(first('\uFEFFGET https://a.test\n  /users\n  ?a=1\n  &b=2 HTTP/1.1').url).toBe(
      'https://a.test/users?a=1&b=2'
    );
  });

  it.each(['GET https://a.test/{{$randomInt 1 10}}/x', 'https://a.test/{{$random.integer(1, 5)}}'])(
    'keeps the spaces inside a helper of "%s"',
    (line) => {
      expect(first(line).url).toBe(line.replace('GET ', ''));
    }
  );

  it('leaves comments out of the headers', () => {
    const { headers, body } = first(
      'GET https://a.test\n# Accept: text/plain\nX-A: 1\n// a note\nX-B: 2\n\nbody'
    );
    expect(headers.map((h) => [h.name, h.value])).toEqual([
      ['X-A', '1'],
      ['X-B', '2'],
    ]);
    expect(body).toEqual([{ text: 'body' }]);
  });

  it('builds the address from a path and the Host header', () => {
    expect(wire('GET /x?a=1\nHost: a.test:8443\nX-A: 1')).toMatchObject({
      url: 'https://a.test:8443/x?a=1',
      headers: [{ key: 'X-A' }],
    });
    expect(wire('GET /x\nHost: a.test').url).toBe('http://a.test/x');
    expect(wire('GET /x').blocked).toMatch(/^line 1: the address has no host/);
  });

  it('separates at ### inside a body, and reads @name = value there as text', () => {
    const doc = parseHttpFile('POST https://a.test\n\n@a = 1\n### heading\nGET https://b.test');
    expect(doc.variables).toEqual([]);
    expect(doc.requests.map((r) => r.body)).toEqual([[{ text: '@a = 1' }], []]);
  });

  it('has no requests in a file without one', () => {
    expect(parseHttpFile('# only a comment\n@a = 1\n').requests).toEqual([]);
    expect(parseHttpFile('').requests).toEqual([]);
  });
});

describe('what is blocked or noted, with its line', () => {
  it.each([
    ['GRPC a.test/Svc/M', ['blocks protocol 1']],
    ['WEBSOCKET wss://a.test', ['blocks protocol 1']],
    ['TRACE https://a.test', ['blocks method 1']],
    ['track https://a.test', ['blocks method 1']],
    ['not a request line', ['blocks request-line 1']],
    ['# @prompt user\nGET https://a.test', ['blocks prompt 1']],
    ['# @disabled\nGET https://a.test', ['blocks disabled 1']],
    ['# @note\nGET https://a.test', ['note confirm 1']],
    ['# @timeout 5\nGET https://a.test', ['note directive 1']],
    ['# @author me\nGET https://a.test', []],
    ['< ./pre.js\nGET https://a.test', ['blocks script-file 1']],
    ['< {% client.global.set("a", 1) %}\nGET https://a.test', ['blocks pre-request-script 1']],
    ['< {% rs.variables.set("a", "1") %}\nGET https://a.test', []],
    ['import ./b.http\nGET https://a.test', ['note import 1']],
    ['run #login', ['note import 1']],
    ['GET https://a.test\n\n> ./handler.js', ['note response-handler 3']],
    ['GET https://a.test\n\n> {%\nclient.test("a", f)\n%}', ['note response-handler 3']],
    ['GET https://a.test\n\n> {% pm.test("a", () => pm.response.json()) %}', []],
    [
      'GET https://a.test\n\n<> ./old.json\n>> new.json',
      ['note response-link 3', 'note response-link 4'],
    ],
    ['GET https://a.test/{{$aadToken}}', ['blocks helper 1']],
    ['GET https://a.test/{{$datetime "dd"}}', ['blocks helper 1']],
    ['GET https://a.test/{{$timestamp 1 y}}', ['blocks helper 1']],
    ['GET https://a.test/{{$randomEmail}}', ['blocks helper 1']],
    ['GET https://a.test/{{$guid}}/{{$datetime iso8601}}', []],
    ['GET https://a.test/{{$processEnv A}}', []],
    ['@a = {{b}}\n@b = {{a}}\nGET https://a.test/{{a}}', ['blocks variable-cycle 2']],
    ['@a = {{a}}\nGET https://a.test/', []],
    ['@a = x\\ny\nGET https://a.test/', ['note variable-escape 1']],
    ['POST https://a.test\nbody', ['note body-start 2']],
    ['POST https://a.test\n\na\n# b', ['note body-comment 4']],
    ['# @name a\nGET https://a.test\n###\n# @name a\nGET https://a.test', ['note repeated-name 5']],
  ])('%j', (source, expected) => {
    expect(issues(source)).toEqual(expected);
  });

  it('keeps the text of scripts for another tool apart', () => {
    const { scripts } = first(
      '< {% rs.log %}\nGET https://a.test\n\n> {% client.test("a") %}\n> {% pm.test("b") %}'
    );
    expect(scripts).toEqual({
      pre: 'rs.log',
      foreignTest: 'client.test("a")',
      test: 'pm.test("b")',
    });
  });

  it('turns the settings on', () => {
    expect(
      first('# @no-redirect\n# @no-cookie-jar\n// @no-auto-encoding\nGET https://a.test').settings
    ).toEqual({ followRedirects: false, disableCookieJar: true, encodeUrlAutomatically: false });
  });
});

describe('GraphQL', () => {
  const query = 'query Q($id: ID) {\n  user(id: $id) { name }\n}';
  it.each([
    'POST https://a.test\nX-REQUEST-TYPE: GraphQL\nX-A: 1',
    'GRAPHQL https://a.test\nX-A: 1',
  ])('reads the query and the variables of %j', (head) => {
    expect(wire(`${head}\n\n${query}\n\n{ "id": 1 }`)).toMatchObject({
      method: 'POST',
      headers: [{ key: 'X-A' }],
      body: { type: 'graphql', raw: query, graphqlVariables: '{ "id": 1 }' },
    });
  });

  it('keeps a query with a blank line whole', () => {
    expect(wire('GRAPHQL https://a.test\n\nquery A { a }\n\n{ b }').body).toEqual({
      type: 'graphql',
      raw: 'query A { a }\n\n{ b }',
    });
  });
});

describe('any text', () => {
  const line = fc.oneof(
    fc.string(),
    fc.constantFrom(
      '###',
      '### a',
      '# @name x',
      '@a = {{b}}',
      '@b = {{a}}',
      'GET https://a.test',
      '',
      '< ./f',
      '<@latin1 f',
      '> {%',
      '%}',
      '{{x.response.body.$.y}}',
      'A: {{$guid}}',
      '--b',
      '< {% rs.a %}'
    )
  );

  it('never throws, and requests never share a line', () => {
    fc.assert(
      fc.property(fc.array(line, { maxLength: 30 }), (lines) => {
        const doc = parseHttpFile(lines.join('\n'));
        httpFileToCollection(doc, { name: 'x' });
        let last = 0;
        for (const { lines: range } of doc.requests) {
          expect(range.start).toBeGreaterThan(last);
          expect(range.request).toBeGreaterThanOrEqual(range.start);
          expect(range.end).toBeGreaterThanOrEqual(range.request);
          last = range.end;
        }
      }),
      { numRuns: 300 }
    );
  });

  it('reads a long line of tokens that is no address quickly', () => {
    const started = Date.now();
    parseHttpFile(`GET ${'{{a}}'.repeat(5000)} x y`);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

it.each(["rs.variables.set('a', '1');", 'client.log(1);', ''])(
  'reports a request lost in a pre-request script without an end: %s',
  (script) => {
    const doc = parseHttpFile(
      `GET http://a\n###\n< {%\n${script}\nGET http://b\n###\nGET http://c`
    );
    expect(doc.requests.map(({ url }) => url)).toEqual(['http://a', '', 'http://c']);
    expect(doc.requests[1]?.issues).toContainEqual(
      expect.objectContaining({ effect: 'blocks', kind: 'script-end', line: 3 })
    );
  }
);

describe('a hostile file', () => {
  const many = (line: (i: number) => string) => Array.from({ length: 20_000 }, (_, i) => line(i));
  const lines = (...parts: string[]) => parts.join('\n');

  it.each<[string, () => string]>([
    ['a long gap in the request line', () => `GET${' '.repeat(500_000)}x y`],
    [
      'blank lines in a GraphQL body',
      () => `POST http://a\nX-REQUEST-TYPE: GraphQL\n\nquery { a }${'\n'.repeat(500_000)}x`,
    ],
    ['many prompts', () => '# @prompt a\n'.repeat(80_000)],
    [
      'many variables and requests',
      () => lines(...many((i) => `@v${i} = 1`), ...many((i) => `###\nGET http://a/{{v${i}}}`)),
    ],
    [
      'a variable with many system variables',
      () => {
        const uses = many((i) => `{{$x${i}}}`).slice(0, 900);
        return `@r = ${uses.join('')}\n${'###\nGET {{r}}\n'.repeat(60_000)}`;
      },
    ],
    [
      'a variable defined many times',
      () => `${'@a = 1\n'.repeat(60_000)}${'###\nGET {{a}}\n'.repeat(40_000)}`,
    ],
    [
      'a variable that uses another many times',
      () => `@a = ${'{{b}}'.repeat(80_000)}\n@b = x\n${'###\nGET {{a}}\n'.repeat(30_000)}`,
    ],
    [
      'a variable that uses many others',
      () => `@a = ${many((i) => `{{b${i}}}`).join('')}\n${'###\nGET {{a}}\n'.repeat(30_000)}`,
    ],
    [
      'a long chain of variables',
      () => lines('@v0 = 1', ...many((i) => `@v${i + 1} = {{v${i}}}`), 'GET http://a/{{v20000}}'),
    ],
  ])('is parsed in linear time: %s', (_, build) => {
    const source = build();
    const start = performance.now();
    httpFileToCollection(parseHttpFile(source), { name: 'x' });
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('is not read above 1 MB', () => {
    const doc = parseHttpFile(`GET http://a\n\n${'x'.repeat(1024 * 1024)}`);
    expect(doc.requests).toEqual([]);
    expect(doc.issues).toMatchObject([{ effect: 'blocks', kind: 'too-large' }]);
  });
});

it('tells its own scripts from those of another tool', () => {
  const kinds = (script: string) =>
    parseHttpFile(`GET http://a\n\n> {% ${script} %}`).requests[0]?.issues.map((i) => i.kind);
  expect(kinds('const response = pm.response; pm.test("a", () => response.json());')).toEqual([]);
  expect(kinds('pm.test("a"); response.body')).toEqual(['response-handler']);
});

it('reads a handler directly below the request line', () => {
  const [request] = parseHttpFile('GET http://a\n> {% client.test("a: b"); %}').requests;
  expect(request).toMatchObject({ headers: [], issues: [{ kind: 'response-handler' }] });
});

it('blocks variables in the file name or type of an upload', () => {
  const kinds = (head: string) => {
    const source = `POST http://a\nContent-Type: multipart/form-data; boundary=b\n\n--b\nContent-Disposition: form-data; ${head}\n\nx\n--b--`;
    const [plan] = httpFileToCollection(parseHttpFile(source), { name: 'x' }).plans;
    return plan?.issues.map((i) => i.kind);
  };
  expect(kinds('name="f"; filename="{{n}}.txt"')).toEqual(['form-file-variable']);
  expect(kinds('name="{{login.response.body.a}}"; filename="a.txt"')).toEqual(['reference']);
  expect(kinds('name="f"; filename="a.txt"')).toEqual([]);
  expect(kinds('name=f; filename={{ n }}.txt')).toEqual(['form-file-variable']);
  expect(kinds('filename="a; name=b"; name="{{login.response.body.a}}"')).toEqual(['reference']);
});
