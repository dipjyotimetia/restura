import { describe, expect, it } from 'vitest';
import type { CollectionItem, HttpRequest } from '@/types';
import { importHttpFile } from '../importers/http-file';

function asHttpRequest(r: unknown): HttpRequest {
  return r as HttpRequest;
}

function itemAt(items: CollectionItem[], index: number): CollectionItem {
  const item = items[index];
  if (!item) throw new Error(`No item at index ${index}`);
  return item;
}

describe('importHttpFile', () => {
  describe('VS Code REST Client dialect', () => {
    it('parses multiple ### blocks into separate requests', () => {
      const source = `### Get user
GET https://api.example.com/users/1
Accept: application/json

### Create user
POST https://api.example.com/users
Content-Type: application/json

{"name": "Ada"}
`;
      const result = importHttpFile(source);
      expect(result.collection.items).toHaveLength(2);

      const first = itemAt(result.collection.items, 0);
      expect(first.name).toBe('Get user');
      const firstReq = asHttpRequest(first.request);
      expect(firstReq.method).toBe('GET');
      expect(firstReq.url).toBe('https://api.example.com/users/1');
      expect(firstReq.headers).toContainEqual(
        expect.objectContaining({ key: 'Accept', value: 'application/json', enabled: true })
      );

      const second = itemAt(result.collection.items, 1);
      expect(second.name).toBe('Create user');
      const secondReq = asHttpRequest(second.request);
      expect(secondReq.method).toBe('POST');
      expect(secondReq.url).toBe('https://api.example.com/users');
      expect(secondReq.body.type).toBe('json');
      expect(secondReq.body.raw).toBe('{"name": "Ada"}');
    });

    it('prefers an explicit @name annotation over the ### trailing text', () => {
      const source = `### fallback name
// @name explicitName
GET https://api.example.com/ping
`;
      const result = importHttpFile(source);
      expect(itemAt(result.collection.items, 0).name).toBe('explicitName');
    });

    it('splits the query string into params and strips it from url', () => {
      const source = `### Search
GET https://api.example.com/search?q=restura&limit={{limit}}
`;
      const result = importHttpFile(source);
      const req = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(req.url).toBe('https://api.example.com/search');
      expect(req.params).toHaveLength(2);
      expect(req.params[0]).toMatchObject({ key: 'q', value: 'restura', enabled: true });
      expect(req.params[1]).toMatchObject({ key: 'limit', value: '{{limit}}', enabled: true });
    });

    it('downgrades a denied method (TRACE) to GET with a warning', () => {
      const source = `### Weird
TRACE https://api.example.com/cache
`;
      const result = importHttpFile(source);
      const req = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(req.method).toBe('GET');
      expect(result.warnings).toContainEqual({
        kind: 'unsupported-method',
        method: 'TRACE',
        requestName: 'Weird',
      });
    });

    it('preserves an extension method (PURGE) verbatim', () => {
      const source = `### Purge
PURGE https://api.example.com/cache
`;
      const result = importHttpFile(source);
      const req = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(req.method).toBe('PURGE');
      expect(result.warnings.some((w) => w.kind === 'unsupported-method')).toBe(false);
    });

    it('flags {{$helpers}} the app has no value for, and keeps every token', () => {
      const source = `### With helpers
GET https://api.example.com/items/{{$guid}}
X-When: {{$datetime "dd-MM-yyyy"}}
`;
      const result = importHttpFile(source);
      const req = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(req.url).toBe('https://api.example.com/items/{{$guid}}');
      expect(result.warnings).toEqual([
        { kind: 'unknown-dynamic-var', varName: 'datetime "dd-MM-yyyy"', count: 1 },
      ]);
    });

    it('synthesizes an Environment from file-level @var declarations', () => {
      const source = `@baseUrl = https://api.example.com
@token = abc123

### Ping
GET {{baseUrl}}/ping
Authorization: Bearer {{token}}
`;
      const result = importHttpFile(source, { fileName: 'sample.http' });
      expect(result.environments).toHaveLength(1);
      const env = result.environments![0]!;
      expect(env.variables).toContainEqual(
        expect.objectContaining({ key: 'baseUrl', value: 'https://api.example.com', enabled: true })
      );
      expect(env.variables).toContainEqual(
        expect.objectContaining({ key: 'token', value: 'abc123', enabled: true })
      );
    });

    it('omits environments when there are no file-level variables', () => {
      const source = `### Ping
GET https://api.example.com/ping
`;
      const result = importHttpFile(source);
      expect(result.environments).toBeUndefined();
    });

    it('uses the provided fileName for the collection name', () => {
      const source = `### Ping
GET https://api.example.com/ping
`;
      const result = importHttpFile(source, { fileName: 'my-service.http' });
      expect(result.collection.name).toBe('my-service');
    });

    it('falls back to a generic collection name when no fileName is given', () => {
      const source = `### Ping
GET https://api.example.com/ping
`;
      const result = importHttpFile(source);
      expect(result.collection.name).toBe('HTTP File Import');
    });
  });

  describe('JetBrains HTTP Client dialect', () => {
    it('stores pre-request and response-handler script blocks verbatim without executing them', () => {
      const source = `### Login
< {%
  client.global.set("authToken", "abc");
%}
POST https://api.example.com/login
Content-Type: application/json

{"user": "ada"}

> {%
  client.test("status is 200", function() {
    client.assert(response.status === 200);
  });
%}
`;
      const result = importHttpFile(source);
      const req = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(req.preRequestScript).toContain('client.global.set("authToken", "abc");');
      expect(req.testScript).toContain('client.test("status is 200"');

      const scriptWarnings = result.warnings.filter((w) => w.kind === 'unrecognized-script-type');
      expect(scriptWarnings).toHaveLength(2);
      for (const w of scriptWarnings) {
        expect(w).toMatchObject({
          kind: 'unrecognized-script-type',
          scriptType: 'jetbrains-http-client-script',
          requestName: 'Login',
        });
      }
    });

    it('does not treat a plain VS Code file as JetBrains dialect', () => {
      const source = `### Ping
GET https://api.example.com/ping
`;
      const result = importHttpFile(source);
      const req = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(req.preRequestScript).toBeUndefined();
      expect(req.testScript).toBeUndefined();
      expect(result.warnings.filter((w) => w.kind === 'unrecognized-script-type')).toHaveLength(0);
    });

    it('preserves inline scripts, bare query flags, XML, form, and text bodies', () => {
      const result = importHttpFile(`### XML
< {% request.variables.set('x', '1'); %}
PUT https://api.example.com/xml?flag&key=value
Content-Type: application/xml

<note />
> {% client.test('ok', () => {}); %}
### Form
POST https://api.example.com/form
Content-Type: application/x-www-form-urlencoded

a=1&b=2
### Text
PATCH https://api.example.com/text
Content-Type: text/plain

plain body`);

      const xml = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(xml.params).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'flag', value: '' }),
          expect.objectContaining({ key: 'key', value: 'value' }),
        ])
      );
      expect(xml.body).toMatchObject({ type: 'xml', raw: '<note />' });
      expect(xml.preRequestScript).toContain("request.variables.set('x', '1');");
      expect(xml.testScript).toContain("client.test('ok'");
      expect(asHttpRequest(itemAt(result.collection.items, 1).request).body).toMatchObject({
        type: 'x-www-form-urlencoded',
      });
      expect(asHttpRequest(itemAt(result.collection.items, 2).request).body).toMatchObject({
        type: 'text',
      });
    });

    it('skips empty and malformed blocks while retaining unclosed script content as inert text', () => {
      const result = importHttpFile(`@token=
###
# only comments
### Not an HTTP request
not a request line
### Body without headers
// comment
GET https://api.example.com/body
unstructured body
### Script
< {% prep();
%}
GET https://api.example.com/script`);

      expect(result.collection.name).toBe('HTTP File Import');
      expect(result.environments?.[0]?.name).toBe('HTTP File Variables');
      expect(result.collection.items).toHaveLength(2);
      expect(asHttpRequest(itemAt(result.collection.items, 0).request).body).toMatchObject({
        type: 'text',
        raw: 'unstructured body',
      });
      expect(asHttpRequest(itemAt(result.collection.items, 1).request).preRequestScript).toBe(
        'prep();'
      );
    });

    it('uses a generated name for unnamed requests and retains same-line script closures', () => {
      const result = importHttpFile(`###

// a comment before the request
< {% request.variables.set('mode', 'test'); %}
GET https://api.example.com/unnamed
> {% client.test('response', () => {}); %}`);

      const request = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(request.name).toBe('Request 1');
      expect(request.preRequestScript).toBe("request.variables.set('mode', 'test');");
      expect(request.testScript).toBe("client.test('response', () => {});");
    });
  });

  describe('file variables declared inside a block', () => {
    it('collects an @var in a block prelude instead of dropping the request', () => {
      const result = importHttpFile(
        '###\n@token = abc\nGET https://x/y\nAuthorization: Bearer {{token}}'
      );
      expect(result.collection.items).toHaveLength(1);
      const request = asHttpRequest(itemAt(result.collection.items, 0).request);
      expect(request.url).toBe('https://x/y');
      expect(request.headers.map((h) => [h.key, h.value])).toEqual([
        ['Authorization', 'Bearer {{token}}'],
      ]);
      expect(result.environments?.[0]?.variables.map((v) => [v.key, v.value])).toEqual([
        ['token', 'abc'],
      ]);
    });

    it('keeps variables from a variables-only block', () => {
      const result = importHttpFile(
        '### Variables\n@baseUrl = https://a\n\n### Get\nGET {{baseUrl}}/x'
      );
      expect(result.collection.items).toHaveLength(1);
      expect(asHttpRequest(itemAt(result.collection.items, 0).request).url).toBe('{{baseUrl}}/x');
      expect(result.environments?.[0]?.variables.map((v) => [v.key, v.value])).toEqual([
        ['baseUrl', 'https://a'],
      ]);
    });
  });

  it('warns about credentials that the CLI would not send', () => {
    const { warnings } = importHttpFile('GET https://a.test\nAuthorization: AWS id key');
    expect(warnings).toMatchObject([{ construct: 'authorization' }]);
  });

  describe('response links after the body', () => {
    const bodyOf = (tail: string) =>
      asHttpRequest(
        itemAt(importHttpFile(`POST https://x/y\n\nhello\n${tail}`).collection.items, 0).request
      ).body.raw;

    it.each([
      '<> ./response.json',
      '>> ./my out.json',
      '>>! C:\\tmp\\out',
      '>> out.json\n# kept for reference',
      '\n>> output',
      '\n<> response\n\n>> ./b.json\n',
    ])('drops %j', (tail) => {
      expect(bodyOf(tail)).toBe('hello');
    });

    it('warns when the link it leaves out reads like body text', () => {
      const imported = (tail: string) =>
        importHttpFile(`POST https://a.test\n\nhello\n\n${tail}\n`);
      expect(imported('>> see you at noon').warnings).toEqual([
        expect.objectContaining({
          construct: 'response link',
          detail: expect.stringContaining('noon'),
        }),
      ]);
      expect(imported('<> ./2024.json').warnings).toEqual([]);
    });

    it.each(['>> see you at example.com', '>> quoted', '# not a comment'])(
      'keeps %j, which is content',
      (tail) => {
        expect(bodyOf(tail)).toBe(`hello\n${tail}`);
      }
    );
  });
});
