import { describe, expect, it } from 'vitest';
import type { HttpRequest, McpRequest, SseRequest } from '@/types';
import { generateCurl } from './curl';
import { graphqlCodeGenerators } from './graphql';
import { mcpCodeGenerators } from './mcp';
import { generatePhp } from './php';
import { prepareCodegen } from './prepare';
import { generatePython } from './python';
import { sseCodeGenerators } from './sse';
import type { GenerateOptions } from './types';
import { websocketCodeGenerators } from './websocket';

const http = (over: Partial<HttpRequest> = {}): HttpRequest => ({
  id: 'r',
  name: 'r',
  type: 'http',
  method: 'POST',
  url: 'https://api.dev/x',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
  ...over,
});
const options = (request: HttpRequest, over: Partial<GenerateOptions> = {}): GenerateOptions => ({
  request,
  resolvedUrl: request.url,
  resolvedHeaders: {},
  resolvedParams: {},
  ...over,
});
const row = (key: string, value: string) => ({ id: `${key}${value}`, key, value, enabled: true });

describe('prepareCodegen names', () => {
  const values = { h: 'X-Real', q: 'page', f: 'field', k: 'X-Api' };
  const prepare = (request: HttpRequest) =>
    prepareCodegen({
      request,
      auth: { type: 'api-key', apiKey: { key: '{{k}}', value: 'v', in: 'header' } },
      values,
      secretNames: new Set(),
      maskSecrets: false,
    });

  it('resolves variables in header, query, form and API key names', () => {
    const out = prepare(
      http({
        headers: [row('{{h}}', '1'), row('x-real', '2')],
        params: [row('{{q}}', '3')],
        body: {
          type: 'form-data',
          formData: [
            { ...row('{{f}}', 'a'), type: 'text' },
            { ...row('{{f}}', ''), type: 'file', fileName: 'a.png' },
          ],
        },
      })
    );
    // Repeated headers combine, as in the app.
    expect(out.resolvedHeaders).toEqual({ 'X-Real': '1, 2', 'X-Api': 'v' });
    expect(out.resolvedUrl).toBe('https://api.dev/x?page=3');
    expect(out.formData?.map((f) => f.key)).toEqual(['field', 'field']);
  });

  it('resolves urlencoded field names', () => {
    const out = prepare(
      http({
        body: {
          type: 'x-www-form-urlencoded',
          formData: [{ ...row('{{f}}', 'a'), type: 'text' }],
        },
      })
    );
    expect(out.request.body.raw).toBe('field=a');
  });
});

describe('HTTP snippets', () => {
  it('keeps repeated form fields in Python', () => {
    const python = generatePython(
      options(http({ body: { type: 'form-data' } }), {
        formData: [
          { key: 'tag', value: 'a', type: 'text' },
          { key: 'tag', value: 'b', type: 'text' },
        ],
      })
    );
    expect(python).toContain('("tag", (None, "a"))');
    expect(python).toContain('("tag", (None, "b"))');
  });

  it('does not wait for a HEAD body', () => {
    expect(generateCurl(options(http({ method: 'HEAD' })))).toMatch(/^curl --head '/);
    expect(
      generateCurl(options(http({ method: 'HEAD', body: { type: 'text', raw: 'x' } })))
    ).toContain('-X HEAD');
    const php = generatePhp(options(http({ method: 'HEAD' })));
    expect(php).toContain('CURLOPT_NOBODY, true');
    expect(php).toContain("CURLOPT_CUSTOMREQUEST, 'HEAD'");
  });

  it('sets the method in PHP only when cURL would pick another', () => {
    expect(generatePhp(options(http({ method: 'GET' })))).not.toContain('CUSTOMREQUEST');
    expect(
      generatePhp(options(http({ method: 'GET', body: { type: 'text', raw: 'x' } })))
    ).toContain("CURLOPT_CUSTOMREQUEST, 'GET'");
  });
});

describe('WebSocket snippets', () => {
  const socket = { url: 'wss://a.test', protocols: ['v1', 'v2'], headers: { 'X-A': '1' } };

  it('passes subprotocols where ws reads them', () => {
    const node = websocketCodeGenerators.nodejs.generate(socket);
    expect(node).toContain('new WebSocket("wss://a.test", ["v1","v2"], {');
    expect(node).not.toContain('protocol:');
    expect(websocketCodeGenerators.nodejs.generate({ url: 'wss://a.test' })).toContain(
      'new WebSocket("wss://a.test");'
    );
  });

  it('sends headers from Python', () => {
    expect(websocketCodeGenerators.python.generate(socket)).toContain(
      'subprotocols=["v1","v2"], additional_headers={"X-A": "1"}'
    );
  });
});

describe('GraphQL snippets', () => {
  const query = 'mutation { a(x: """b\\d""", y: "`${z}`") }';
  const input = { url: 'https://a.test', query, variables: { on: true, none: null } };

  it('writes a query with backticks and block strings as valid source', () => {
    expect(graphqlCodeGenerators.javascript.generate(input)).toContain('y: "\\`\\${z}\\`"');
    const python = graphqlCodeGenerators.python.generate(input);
    expect(python).toContain('a(x: \\"\\"\\"b\\\\d\\"\\"\\", y:');
    expect(python).toContain('variables = {"on": True, "none": None}');
  });
});

describe('MCP snippets', () => {
  const mcp = (defaultParams: string): McpRequest =>
    ({
      id: 'm',
      name: 'm',
      type: 'mcp',
      transport: 'streamable-http',
      url: 'https://a.test/mcp',
      headers: [],
      auth: { type: 'none' },
      defaultMethod: 'tools/call',
      defaultParams,
    }) as McpRequest;

  it.each([
    ['{ "name": "x" }', '"params":{"name":"x"}'],
    ['{"id": {{id}}}', '"params":{"id": {{id}}}'],
  ])('writes params %s', (params, expected) => {
    expect(mcpCodeGenerators.curl.generate({ request: mcp(params) })).toContain(expected);
  });

  it('leaves out blank params and prefers the ones given', () => {
    expect(mcpCodeGenerators.curl.generate({ request: mcp('  ') })).not.toContain('params');
    expect(
      mcpCodeGenerators.typescriptSdk.generate({ request: mcp('{'), params: { a: 1 } })
    ).toContain('params: {"a":1}');
  });
});

describe('SSE snippets', () => {
  it('includes the Params rows', () => {
    const request: SseRequest = {
      id: 's',
      name: 's',
      type: 'sse',
      url: 'https://a.test/events',
      headers: [],
      params: [row('topic', 'a'), row('topic', '{{b}}'), { ...row('off', '1'), enabled: false }],
      auth: { type: 'none' },
    };
    for (const generator of Object.values(sseCodeGenerators)) {
      expect(generator.generate({ request })).toContain(
        'https://a.test/events?topic=a&topic={{b}}'
      );
    }
  });
});
