/**
 * The card lines for one send, per request and body type (pure). That they
 * match what goes on the wire is `sendCard.wire.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { RunVariables } from '@/features/collections/lib/runVariables';
import type { Collection, HttpRequest, Request } from '@/types';
import { MAX_BLOCK_CHARS } from '../cardText';
import { previewSend } from '../sendPreview';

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
const target = (request: Request, run = vars(), root = collection()) =>
  preview(request, run, root).target.map(({ text }) => text);
const content = (request: Request, run = vars(), root = collection()) =>
  preview(request, run, root)
    .content()
    .map(({ text }) => text)
    .join('\n');

describe('previewSend: URL', () => {
  it('fills path variables and the default scheme', () => {
    expect(
      target(
        http({ url: 'api.test/users/:id', pathVariables: [row('id', '{{user}}')] }),
        vars({ environmentVars: { user: 'a/b' } })
      )
    ).toEqual(['POST api.test/users/:id', 'Resolves to: POST https://api.test/users/a%2Fb']);
  });

  it('keeps a secret variable as written and says when it is in the host', () => {
    const run = vars({ environmentVars: { host: 'hidden.test' }, secretNames: ['host'] });
    expect(target(http({ url: 'https://{{host}}/x' }), run)).toEqual([
      'POST https://{{host}}/x',
      'Not shown: {{host}} in the host part of the URL (secret, or not set yet)',
    ]);
    // The same when a plain variable brings the secret in: the send refuses it.
    const nested = vars({ ...run, environmentVars: { host: 'hidden.test', base: '{{host}}' } });
    expect(target(http({ url: 'https://{{base}}/x' }), nested).join()).not.toContain('hidden.test');
  });

  it('leaves an unknown variable, and does not guess a scheme for it', () => {
    expect(target(http({ url: '{{baseUrl}}/x' }))[0]).toBe('POST {{baseUrl}}/x');
    expect(target(http({ url: '' }))).toEqual(['POST ']);
  });

  it('spells out characters that could break or reorder a card line', () => {
    // A line break in the path is sent percent-encoded (`sendCard.wire.test.ts`).
    expect(target(http({ url: 'https://api.test/\nNo scripts\u202e' }))).toEqual([
      'POST https://api.test/\\u{a}No scripts\\u{202e}',
      'Resolves to: POST https://api.test/%0ANo scripts\\u{202e}',
    ]);
  });

  it('names the host that is dialled, not one the text suggests', () => {
    const shown = (url: string) => target(http({ url })).at(-1);
    expect(shown('https://evil.test\\@api.test/x')).toBe('POST https://evil.test\\@api.test/x');
    expect(shown('https://evil.test\t:80\n80/x')).toBe('POST https://evil.test:8080/x');
    expect(preview(http({ url: 'https://evil.test\\@api.test/x' })).origin.text).toBe(
      'POST https://evil.test'
    );
    expect(shown('https://api.test@evil.test/x')).toBe(
      'POST https://(credentials hidden)@evil.test/x'
    );
    expect(shown('https://\u0430pi.test/')).toBe('POST https://xn--pi-6kc.test/');
  });

  it('cuts a long URL after its host and shows all of it at the end', () => {
    const url = `https://${'a'.repeat(3_000)}@evil.test/${'b'.repeat(3_000)}`;
    expect(target(http({ url }))[0]).toMatch(
      /^POST https:\/\/\(credentials hidden\)@evil\.test\/b+… \(\d+ characters in total\)$/
    );
    expect(content(http({ url }))).toContain('b'.repeat(3_000));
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
    const raw = 'x'.repeat(MAX_BLOCK_CHARS + 7);
    const text = content(http({ body: { type: 'text', raw } }));
    expect(text).toContain(`first ${MAX_BLOCK_CHARS} of ${raw.length} characters`);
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
    expect(shown.target.map(({ text }) => text)).toEqual([
      'grpc {{host}}',
      'Resolves to: grpc grpc.test:443',
    ]);
    expect(shown.content().map(({ text }) => text)).toEqual([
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
    expect(lines.map(({ text }) => text)).toEqual([
      'Calls: tools/call',
      'Params, 17 characters:\n  {"name":"refund"}',
    ]);
  });
});

describe('previewSend: other servers and settings', () => {
  const contacts = (request: Request, root = collection()) =>
    preview(request, vars(), root).contacts.map(({ text }) => text);
  const settings = (over: HttpRequest['settings']) => contacts(http({ settings: over }));
  const oauth2 = {
    accessToken: 'a',
    refreshToken: 'r',
    clientId: 'c',
    tokenUrl: 'https://login.test/token',
    expiresAt: 1,
  };

  it('adds nothing to an ordinary send', () => {
    expect(contacts(http())).toEqual([]);
    expect(settings({ verifySsl: true, followAuthHeader: false })).toEqual([]);
  });

  it('names the login server only when the send can renew the login', () => {
    const line = ['Renews an expired login at: https://login.test/token'];
    expect(contacts(http({ auth: { type: 'oauth2', oauth2 } }))).toEqual(line);
    // It may expire while the card is open or the run goes on.
    const later = { ...oauth2, expiresAt: Date.now() + 86_400_000 };
    expect(contacts(http({ auth: { type: 'oauth2', oauth2: later } }))).toEqual(line);
    const { refreshToken: _, ...fixed } = oauth2;
    expect(contacts(http({ auth: { type: 'oauth2', oauth2: fixed } }))).toEqual([]);
    const kept = { ...oauth2, refreshToken: { kind: 'handle' as const, id: 'h-1' } };
    expect(contacts(http({ auth: { type: 'oauth2', oauth2: kept } }))).toEqual([]);
    // "No Auth" keeps the login of the collection away.
    const root = { ...collection(), auth: { type: 'oauth2' as const, oauth2 } };
    expect(contacts(http(), root)).toEqual(line);
    expect(contacts(http({ auth: { type: 'none', inherit: false } }), root)).toEqual([]);
  });

  it('names where an MCP server sign-in goes', () => {
    const mcp = (issuer?: string): Request => ({
      id: 'm',
      name: 'M',
      type: 'mcp',
      url: 'https://mcp.test',
      transport: 'streamable-http',
      headers: [],
      auth: {
        type: 'oauth2',
        oauth2: {
          accessToken: '',
          grantType: 'authorization_code',
          ...(issuer ? { issuer } : {}),
        },
      },
    });
    expect(contacts(mcp('https://login.test'))).toEqual(['Signs in at: https://login.test']);
    expect(contacts(mcp())).toEqual(['Signs in at: the login server this MCP server names']);
    // Which one is used depends on whether the login has expired when it is sent.
    const both = mcp('https://login.test');
    Object.assign(both.auth.oauth2 ?? {}, { ...oauth2, accessToken: '' });
    expect(contacts(both)).toEqual([
      'Renews an expired login at: https://login.test/token',
      'Signs in at: https://login.test',
    ]);
  });

  it('says when the Authorization header follows a redirect to another host', () => {
    const line = 'Keeps the Authorization header when redirected to another host';
    expect(settings({ followAuthHeader: true })).toEqual([line]);
    expect(settings({ followAuthHeader: true, followRedirects: false })).toEqual([]);
  });

  it('names a proxy that is on, without its password', () => {
    const proxy = {
      enabled: true,
      type: 'http' as const,
      host: 'proxy.test\nNo scripts',
      port: 8080,
      auth: { username: 'u', password: 'hunter2' },
    };
    expect(settings({ proxy })).toEqual(['Through proxy: http://proxy.test\\u{a}No scripts:8080']);
    expect(settings({ proxy: { ...proxy, enabled: false } })).toEqual([]);
  });
});
