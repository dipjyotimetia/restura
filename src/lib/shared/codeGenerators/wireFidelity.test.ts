import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { AuthConfig, HttpRequest } from '@/types';
import { generateCurl } from './curl';
import { generateJavaScript } from './javascript';
import { generateNodeJS } from './nodejs';
import { generatePhp } from './php';
import { type CodegenInput, prepareCodegen } from './prepare';
import { generatePython } from './python';
import { jsonBodyExpression } from './types';

const base: HttpRequest = {
  id: 'r',
  name: 'R',
  type: 'http',
  method: 'POST',
  url: 'http://h/x',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};
const prepare = (request: Partial<HttpRequest>, input: Partial<CodegenInput> = {}) =>
  prepareCodegen({
    request: { ...base, ...request },
    auth: { type: 'none' },
    values: {},
    secretNames: new Set(),
    maskSecrets: false,
    ...input,
  });
const json = (raw: string) => prepare({ body: { type: 'json', raw } });
const row = (key: string, value: string) => ({ id: key, key, value, enabled: true });

/** Runs the snippet with a stub in place of the HTTP client and returns what it was given. */
function run(code: string, client: 'fetch' | 'axios'): Record<string, unknown> {
  const script =
    client === 'fetch'
      ? `const fetch = async (u, o) => (console.log(JSON.stringify(o)), new Response('{}'));\n${code.replace('console.log(data)', '0')}`
      : `const require = () => async (c) => (console.log(JSON.stringify({ ...c, transform: String(c.transformRequest) })), {});\n${code.replace(/console\.log/g, 'String')}`;
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
}

describe('JSON bodies in snippets', () => {
  const exact = '{"id":12345678901234567890,"f":1.0}';

  it('writes numbers and keys JavaScript would change as the exact text', () => {
    expect(jsonBodyExpression('{"a": [1, 2.5, "x"]}').object).toBe(true);
    for (const raw of [exact, '{"n":1e3}', '{"a":1,"a":2}', '{"2":0,"1":0}']) {
      expect(jsonBodyExpression(raw), raw).toMatchObject({ object: false });
    }
    expect(run(generateJavaScript(json(exact)), 'fetch').body).toBe(exact);
    expect(run(generateNodeJS(json(exact)), 'axios').data).toBe(exact);
  });

  it('keeps axios from quoting a body that is not strict JSON', () => {
    const lenient = '{"a":1,} // comment';
    const config = run(generateNodeJS(json(lenient)), 'axios');
    expect(config.data).toBe(lenient);
    expect(config.transform).toBe('(data) => data');
    expect(generateNodeJS(json('{"a":1}'))).not.toContain('transformRequest');
    expect(generateNodeJS(prepare({ body: { type: 'text', raw: 'hi' } }))).not.toContain(
      'transformRequest'
    );
  });

  it('does not parse a body in Python that json.loads would refuse or respell', () => {
    for (const raw of ['{"n":{{id}}}', exact]) {
      const code = generatePython(json(raw));
      expect(code).toContain(`data = ${JSON.stringify(raw)}`);
      expect(code).not.toContain('json_data');
    }
    expect(generatePython(json('{"a":true}'))).toContain('json=json_data');
  });
});

describe('auth in snippets', () => {
  const header = (value: string) => ({ headers: [row('authorization', value)] });
  const bearer: AuthConfig = { type: 'bearer', bearer: { token: 't' } };

  it('percent-encodes an API key placed in the query', () => {
    const auth: AuthConfig = {
      type: 'api-key',
      apiKey: { key: 'api key', value: 'k+&=', in: 'query' },
    };
    expect(prepare({}, { auth }).resolvedUrl).toBe('http://h/x?api%20key=k%2B%26%3D');
    expect(prepare({}, { auth, maskSecrets: true }).resolvedUrl).toContain('=<api-key>');
  });

  it('lets auth replace a header row, unless the auth is empty', () => {
    expect(prepare(header('Custom z'), { auth: bearer }).resolvedHeaders).toEqual({
      Authorization: 'Bearer t',
    });
    for (const type of ['bearer', 'basic', 'none'] as const) {
      expect(prepare(header('Custom z'), { auth: { type } }).resolvedHeaders).toEqual({
        authorization: 'Custom z',
      });
    }
  });

  it('moves credentials in the URL to a Basic header', () => {
    const url = 'http://us%40er:p@h/x';
    expect(prepare({ url })).toMatchObject({
      resolvedUrl: 'http://h/x',
      resolvedHeaders: { Authorization: `Basic ${btoa('us@er:p')}` },
    });
    expect(prepare({ url }, { maskSecrets: true }).resolvedHeaders).toEqual({
      Authorization: 'Basic <base64(username:password)>',
    });
    expect(prepare({ url: 'http://u:{{pw}}@h/x' }).resolvedHeaders).toEqual({
      Authorization: 'Basic <base64(username:password)>',
    });
    expect(prepare({ url }, { auth: bearer }).resolvedHeaders).toEqual({
      Authorization: 'Bearer t',
    });
    expect(prepare({ url, ...header('own') }).resolvedHeaders).toEqual({ authorization: 'own' });
  });
});

describe('files, empty headers and HEAD in snippets', () => {
  const file = (key: string, fileName: string, contentType?: string) => ({
    ...row(key, ''),
    type: 'file' as const,
    fileName,
    ...(contentType ? { contentType } : {}),
  });
  const upload = prepare({
    body: {
      type: 'form-data',
      formData: [file('a', 'my "x";v2.txt', 'text/plain'), file('b', 'b.bin')],
    },
  });

  it('gives every file of a fetch upload its own input', () => {
    const code = generateJavaScript(upload);
    expect(code).toContain('form.append("a", file1, ');
    expect(code).toContain('const file2 = document.querySelector("#file2").files[0]; // b.bin');
    expect(code).toContain('form.append("b", file2, "b.bin");');
  });

  it('quotes a file name cURL would split, and keeps the type', () => {
    expect(generateCurl(upload)).toContain(`-F 'a=@"my \\"x\\";v2.txt";type=text/plain'`);
    expect(generateCurl(upload)).toContain(`-F 'b=@b.bin'`);
    const python = generatePython(upload);
    expect(python).toContain('"rb"), "text/plain")),');
    expect(python).toContain('("b", open("b.bin", "rb")),');
  });

  it('sends an empty header from PHP, and reads no body after HEAD', () => {
    expect(generatePhp(prepare({ headers: [row('X-Empty', '')] }))).toContain("'X-Empty;'");
    const head = generateJavaScript(prepare({ method: 'HEAD' }));
    expect(head).not.toContain('response.json()');
    expect(head).toContain('response.status');
  });

  it('says that a dynamic variable is filled in by Restura', () => {
    const { notes, resolvedUrl } = prepare(
      { url: 'http://h/{{$guid}}/{{$guid}}/{{$mine}}' },
      { values: { $mine: '1' } }
    );
    expect(resolvedUrl).toBe('http://h/{{$guid}}/{{$guid}}/1');
    expect(notes).toEqual([expect.stringMatching(/^\{\{\$guid\}\}: Restura fills this in/)]);
  });
});
