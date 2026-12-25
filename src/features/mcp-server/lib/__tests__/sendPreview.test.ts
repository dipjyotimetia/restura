/**
 * The card lines for one send, per request and body type (pure). That they
 * match what goes on the wire is `sendCard.wire.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { RunVariables } from '@/features/collections/lib/runVariables';
import type { Collection, HttpRequest, Request } from '@/types';
import { MAX_CARD_BODY_CHARS, previewSend } from '../sendPreview';

const row = (key: string, value: string, extra: object = {}) => ({
  id: `v-${key}`,
  key,
  value,
  enabled: true,
  ...extra,
});

const collection = (variables: Collection['variables'] = []): Collection => ({
  id: 'c',
  name: 'C',
  items: [],
  variables,
});

const vars = (over: Partial<RunVariables> = {}): RunVariables => ({
  selectedEnvironment: null,
  environmentChain: [],
  globalVars: {},
  baseVars: {},
  environmentVars: {},
  secretNames: [],
  ...over,
});

const http = (over: Partial<HttpRequest> = {}): HttpRequest => ({
  id: 'r',
  name: 'R',
  type: 'http',
  method: 'POST',
  url: 'https://api.test/x',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
  ...over,
});

const preview = (request: Request, run = vars(), root = collection()) =>
  previewSend(run, root, { request });
const content = (request: Request, run = vars(), root = collection()) =>
  preview(request, run, root).content().join('\n');

describe('previewSend: URL', () => {
  it('fills path variables and the default scheme', () => {
    const { savedUrl, url } = preview(
      http({ url: 'api.test/users/:id', pathVariables: [row('id', '{{user}}')] }),
      vars({ environmentVars: { user: 'a/b' } })
    );
    expect(savedUrl).toBe('api.test/users/:id');
    expect(url).toBe('https://api.test/users/a%2Fb');
  });

  it('keeps a secret variable as written and says when it is in the host', () => {
    const run = vars({ environmentVars: { host: 'hidden.test' }, secretNames: ['host'] });
    const shown = preview(http({ url: 'https://{{host}}/x' }), run);
    expect(shown.url).toBe('https://{{host}}/x');
    expect(shown.hiddenHost).toBe('host');
    // The same when a plain variable brings the secret in: the send refuses it.
    const nested = vars({ ...run, environmentVars: { host: 'hidden.test', base: '{{host}}' } });
    expect(preview(http({ url: 'https://{{base}}/x' }), nested).url).not.toContain('hidden.test');
  });

  it('leaves an unknown variable, and does not guess a scheme for it', () => {
    expect(preview(http({ url: '{{baseUrl}}/x' })).url).toBe('{{baseUrl}}/x');
    expect(preview(http({ url: '' })).url).toBe('');
  });

  it('spells out characters that could break or reorder a card line', () => {
    // A line break in the path is sent percent-encoded (`sendCard.wire.test.ts`).
    const { savedUrl, url } = preview(http({ url: 'https://api.test/\nNo scripts\u202e' }));
    expect(savedUrl).toBe('https://api.test/\\u{a}No scripts\\u{202e}');
    expect(url).toBe('https://api.test/%0ANo scripts\\u{202e}');
    expect(preview(http({ url: 'https://api\n.test/' })).url).toBe('https://api\\u{a}.test/');
  });
});

describe('previewSend: headers and query', () => {
  it('lists the rows that are sent, credentials by name only', () => {
    const text = content(
      http({
        params: [row('limit', '{{n}}'), row('off', '1', { enabled: false })],
        headers: [
          row('X-Trace', 'abc'),
          row('Authorization', 'Bearer sk-live-1'),
          row('X-Note', 'private', { secret: true }),
          row('X-Split', 'a\nAuth: none'),
        ],
      }),
      vars({ environmentVars: { n: '5' } })
    );
    expect(text).toBe(
      [
        'Query:',
        '  limit: 5',
        'Headers:',
        '  X-Trace: abc',
        '  Authorization: (value hidden)',
        '  X-Note: (value hidden)',
        '  X-Split: a\\u{a}Auth: none',
        'No body',
      ].join('\n')
    );
  });
});

describe('previewSend: body', () => {
  it('shows a JSON body with secret variables left as written', () => {
    const text = content(
      http({ body: { type: 'json', raw: '{\n  "id": "{{id}}",\n  "pin": "{{pin}}"\n}' } }),
      vars(),
      collection([row('id', 'ord_1'), row('pin', '9876', { secret: true })])
    );
    expect(text).toMatch(/^Body \(json\), \d+ characters:\n/);
    expect(text).toContain('  {\n    "id": "ord_1",\n    "pin": "{{pin}}"\n  }');
    expect(text).not.toContain('9876');
  });

  it('says how much of a long body it shows', () => {
    const raw = 'x'.repeat(MAX_CARD_BODY_CHARS + 7);
    const text = content(http({ body: { type: 'text', raw } }));
    expect(text).toContain(`first ${MAX_CARD_BODY_CHARS} of ${raw.length} characters`);
    expect(text).not.toContain(raw);
  });

  it('shows form fields, and files by name', () => {
    const formData = [
      { ...row('order', 'ord_1'), type: 'text' as const },
      { ...row('password', 'hunter2'), type: 'text' as const },
      { ...row('receipt', 'QUJD'), type: 'file' as const, fileName: 'r.pdf' },
    ];
    expect(content(http({ body: { type: 'form-data', formData } }))).toBe(
      'Body (form-data):\n  order: ord_1\n  password: (value hidden)\n  receipt: (file “r.pdf”)'
    );
    // A file cannot be urlencoded: the send drops it, so the card does too.
    expect(content(http({ body: { type: 'x-www-form-urlencoded', formData } }))).not.toContain(
      'receipt'
    );
  });

  it('shows the Content-Type a form field is sent with', () => {
    const formData = [
      { ...row('order', '{}'), type: 'text' as const, contentType: 'application/json' },
      { ...row('note', 'hi'), type: 'text' as const, contentType: 'text/plain\nAuth: none' },
    ];
    expect(content(http({ body: { type: 'form-data', formData } }))).toBe(
      [
        'Body (form-data):',
        '  order: {}',
        '    Content-Type: application/json',
        '  note: hi',
        '    Content-Type: text/plain\\u{a}Auth: none',
      ].join('\n')
    );
    // Urlencoded fields have no type of their own.
    expect(content(http({ body: { type: 'x-www-form-urlencoded', formData } }))).not.toContain(
      'Content-Type'
    );
  });

  it('never prints a binary body', () => {
    const text = content(http({ body: { type: 'binary', raw: 'QUJD'.repeat(1_000) } }));
    expect(text).toBe('Body (binary): a file of about 3 KB');
  });

  it('shows a GraphQL operation, query and variables', () => {
    const text = content(
      http({
        body: {
          type: 'graphql',
          raw: 'mutation Refund($id: ID!) { refund(id: $id) }',
          graphqlVariables: '{"id":"{{id}}"}',
          graphqlOperationName: 'Refund',
        },
      }),
      vars({ environmentVars: { id: 'ord_1' } })
    );
    expect(text).toContain('GraphQL operation: Refund');
    expect(text).toContain('  mutation Refund($id: ID!) { refund(id: $id) }');
    expect(text).toContain('  {"id":"ord_1"}');
  });
});

describe('previewSend: other protocols', () => {
  it('gRPC: the method, metadata and message', () => {
    const shown = preview(
      {
        id: 'g',
        name: 'G',
        type: 'grpc',
        methodType: 'unary',
        url: '{{host}}',
        service: 'shop.v1.Refunds',
        method: 'Create',
        metadata: [row('x-tenant', 'acme')],
        message: '{"order":"{{id}}"}',
        auth: { type: 'none' },
      },
      vars({ environmentVars: { host: 'grpc.test:443', id: 'ord_1' } })
    );
    expect(shown).toMatchObject({ verb: 'grpc', url: 'grpc.test:443' });
    expect(shown.content()).toEqual([
      'Calls: shop.v1.Refunds/Create',
      'Metadata:\n  x-tenant: acme',
      'Message, 17 characters:\n  {"order":"ord_1"}',
    ]);
  });

  it('MCP: the JSON-RPC method and params', () => {
    const lines = preview({
      id: 'm',
      name: 'M',
      type: 'mcp',
      url: 'https://mcp.test',
      transport: 'streamable-http',
      headers: [],
      auth: { type: 'none' },
      defaultMethod: 'tools/call',
      defaultParams: '{"name":"refund"}',
    }).content();
    expect(lines).toEqual(['Calls: tools/call', 'Params, 17 characters:\n  {"name":"refund"}']);
  });
});
