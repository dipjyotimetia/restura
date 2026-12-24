import { describe, expect, it } from 'vitest';
import type { CollectionItem, HttpRequest } from '../../types';
import { exportPostmanV21, importPostmanCollection } from './index';
import { getPostmanSidecar } from './sidecar';

const V21 = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

function req(item: CollectionItem | undefined): HttpRequest {
  return item?.request as HttpRequest;
}

function one(request: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    info: { name: 'C', schema: V21 },
    item: [
      {
        name: 'R',
        request: { method: 'GET', url: 'https://api.example.com/x', ...request },
        ...extra,
      },
    ],
  };
}

function constructs(warnings: ReadonlyArray<{ kind: string; construct?: string }>): string[] {
  return warnings.map((w) => w.construct ?? w.kind).sort();
}

describe('importPostmanCollection (shared, SDK-free)', () => {
  it('maps OAuth1 auth to the Restura oauth1 block', () => {
    const { collection, report } = importPostmanCollection(
      one({
        auth: {
          type: 'oauth1',
          oauth1: [
            { key: 'consumerKey', value: 'ck' },
            { key: 'consumerSecret', value: 'cs' },
            { key: 'token', value: 'at' },
            { key: 'tokenSecret', value: 'ats' },
            { key: 'signatureMethod', value: 'HMAC-SHA256' },
            { key: 'realm', value: 'r' },
          ],
        },
      })
    );
    expect(req(collection.items[0]).auth).toEqual({
      type: 'oauth1',
      oauth1: {
        consumerKey: 'ck',
        consumerSecret: 'cs',
        accessToken: 'at',
        accessTokenSecret: 'ats',
        signatureMethod: 'HMAC-SHA256',
        realm: 'r',
      },
    });
    expect(report.warnings).toEqual([]);
  });

  it('OAuth1 with an unsupported signature method is reported and kept raw', () => {
    const auth = {
      type: 'oauth1',
      oauth1: [
        { key: 'consumerKey', value: 'ck' },
        { key: 'signatureMethod', value: 'RSA-SHA1' },
      ],
    };
    const { collection, report } = importPostmanCollection(one({ auth }));
    expect(req(collection.items[0]).auth?.oauth1?.signatureMethod).toBeUndefined();
    // Mapped keys (consumerKey) are not duplicated into the sidecar (ADR-0007).
    expect(getPostmanSidecar(collection.items[0]!)?.auth).toEqual({
      type: 'oauth1',
      oauth1: [{ key: 'signatureMethod', value: 'RSA-SHA1' }],
    });
    expect(constructs(report.warnings)).toEqual(['oauth1-options']);
  });

  it('maps NTLM auth to the Restura ntlm block', () => {
    const { collection } = importPostmanCollection(
      one({
        auth: {
          type: 'ntlm',
          ntlm: [
            { key: 'username', value: 'u' },
            { key: 'password', value: 'p' },
            { key: 'domain', value: 'CORP' },
            { key: 'workstation', value: 'WS1' },
          ],
        },
      })
    );
    expect(req(collection.items[0]).auth).toEqual({
      type: 'ntlm',
      ntlm: { username: 'u', password: 'p', domain: 'CORP', workstation: 'WS1' },
    });
  });

  it('accepts v2.0 object-map auth params and string URLs with a query', () => {
    const { collection, report } = importPostmanCollection({
      info: {
        name: 'C',
        schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json',
      },
      item: [
        {
          name: 'R',
          request: {
            method: 'get',
            url: 'https://a.example.com/?q=1',
            auth: { type: 'basic', basic: { username: 'u', password: 'p' } },
          },
        },
      ],
    });
    const r = req(collection.items[0]);
    expect(r.method).toBe('GET');
    expect(r.url).toBe('https://a.example.com/');
    expect(r.params.map((p) => [p.key, p.value])).toEqual([['q', '1']]);
    expect(r.auth).toEqual({ type: 'basic', basic: { username: 'u', password: 'p' } });
    expect(report.sourceVersion).toBe('2.0');
  });

  it('builds the URL from structured parts when raw is absent', () => {
    const { collection } = importPostmanCollection(
      one({
        url: {
          protocol: 'https',
          host: ['api', 'example', 'com'],
          port: '8443',
          path: ['v1', ':id'],
          query: [{ key: 'a', value: 'b', disabled: true }],
        },
      })
    );
    const r = req(collection.items[0]);
    expect(r.url).toBe('https://api.example.com:8443/v1/:id');
    expect(r.params).toEqual([expect.objectContaining({ key: 'a', value: 'b', enabled: false })]);
  });

  it('unsupported auth (hawk) → none + warning + raw auth kept in the _postman sidecar', () => {
    const hawk = {
      type: 'hawk',
      hawk: [
        { key: 'authId', value: 'id-1' },
        { key: 'authKey', value: 'hawk-secret' },
      ],
    };
    const { collection, report } = importPostmanCollection(one({ auth: hawk }));
    const item = collection.items[0]!;
    expect(req(item).auth).toEqual({ type: 'none' });
    expect(report.warnings).toEqual([
      { kind: 'unsupported-auth', authType: 'hawk', requestName: 'R' },
    ]);
    expect(getPostmanSidecar(item)?.auth).toEqual(hawk);
  });

  it('unsupported folder auth is kept on the folder sidecar', () => {
    const edgegrid = { type: 'edgegrid', edgegrid: [{ key: 'clientSecret', value: 's' }] };
    const { collection, report } = importPostmanCollection({
      info: { name: 'C', schema: V21 },
      item: [{ name: 'F', auth: edgegrid, item: [] }],
    });
    expect(getPostmanSidecar(collection.items[0]!)?.auth).toEqual(edgegrid);
    expect(collection.items[0]!.auth).toBeUndefined();
    expect(report.warnings).toEqual([
      { kind: 'unsupported-auth', authType: 'edgegrid', requestName: 'F' },
    ]);
  });

  it('saved responses → warning + kept in the sidecar', () => {
    const response = [{ name: 'ok', code: 200, header: [], body: '{"a":1}' }];
    const { collection, report } = importPostmanCollection(one({}, { response }));
    const item = collection.items[0]!;
    expect(getPostmanSidecar(item)?.response).toEqual(response);
    expect(report.warnings).toEqual([
      expect.objectContaining({
        kind: 'unmodelled-construct',
        construct: 'saved-responses',
        requestName: 'R',
      }),
    ]);
  });

  it('protocolProfileBehavior, item variables, extra events and file body are reported + kept', () => {
    const { collection, report } = importPostmanCollection(
      one(
        { body: { mode: 'file', file: { src: '/tmp/a.bin' } } },
        {
          protocolProfileBehavior: { followRedirects: false },
          variable: [{ key: 'v', value: '1' }],
          event: [
            { listen: 'test', script: { exec: ['pm.test("a")'] } },
            { listen: 'test', script: { exec: ['pm.test("b")'] } },
          ],
        }
      )
    );
    const item = collection.items[0]!;
    const sidecar = getPostmanSidecar(item);
    // A mapped setting is applied, not kept for reference.
    expect(req(item).settings).toEqual({ followRedirects: false });
    expect(sidecar?.protocolProfileBehavior).toBeUndefined();
    expect(sidecar?.variable).toEqual([{ key: 'v', value: '1' }]);
    expect(sidecar?.event).toEqual([{ listen: 'test', script: { exec: ['pm.test("a")'] } }]);
    expect(sidecar?.body).toEqual({ mode: 'file', file: { src: '/tmp/a.bin' } });
    // Last same-kind event still wins (pre-existing behaviour).
    expect(req(item).testScript).toBe('rs.test("b")');
    expect(req(item).body).toEqual({ type: 'binary' });
    expect(constructs(report.warnings)).toEqual(['extra-events', 'file-body', 'item-variables']);
  });

  it('collection-level protocolProfileBehavior lands on the root sidecar', () => {
    const { collection, report } = importPostmanCollection({
      info: { name: 'C', schema: V21 },
      item: [],
      protocolProfileBehavior: { strictSSL: false },
    });
    expect(getPostmanSidecar(collection)?.protocolProfileBehavior).toEqual({ strictSSL: false });
    expect(constructs(report.warnings)).toEqual(['protocol-profile-behavior']);
  });

  it('oauth2 PKCE is reported + raw auth kept', () => {
    const auth = {
      type: 'oauth2',
      oauth2: [
        { key: 'grant_type', value: 'authorization_code_with_pkce' },
        { key: 'challengeAlgorithm', value: 'S256' },
      ],
    };
    const { collection, report } = importPostmanCollection(one({ auth }));
    expect(req(collection.items[0]).auth?.oauth2?.grantType).toBe('authorization_code');
    expect(getPostmanSidecar(collection.items[0]!)?.auth).toEqual(auth);
    expect(constructs(report.warnings)).toEqual(['oauth2-grant']);
  });

  it('oauth2 implicit is reported + raw auth kept', () => {
    const auth = { type: 'oauth2', oauth2: [{ key: 'grant_type', value: 'implicit' }] };
    const { collection, report } = importPostmanCollection(one({ auth }));
    expect(req(collection.items[0]).auth?.oauth2?.grantType).toBeUndefined();
    expect(getPostmanSidecar(collection.items[0]!)?.auth).toEqual(auth);
    expect(constructs(report.warnings)).toEqual(['oauth2-grant']);
  });

  it('applies the injected script transform and records the source version', () => {
    const { collection, report } = importPostmanCollection(
      one({}, { event: [{ listen: 'prerequest', script: { exec: ['pm.x()'] } }] }),
      { transformScript: (s) => s.replace('pm.', 'rs.') }
    );
    expect(req(collection.items[0]).preRequestScript).toBe('rs.x()');
    expect(report.sourceVersion).toBe('2.1');
  });

  it('a clean collection carries no sidecar', () => {
    const { collection } = importPostmanCollection(one({}));
    expect(getPostmanSidecar(collection.items[0]!)).toBeUndefined();
    expect('_postman' in collection).toBe(false);
    expect('_postman' in collection.items[0]!).toBe(false);
  });

  it('defaults to the pm.* → rs.* script migration', () => {
    const { collection } = importPostmanCollection(
      one({}, { event: [{ listen: 'test', script: { exec: ['pm.expect(1)'] } }] })
    );
    expect(req(collection.items[0]).testScript).toBe('rs.expect(1)');
  });
});

describe('URL path variables and fragments (SDK parity)', () => {
  const rows = (r: HttpRequest) => (r.pathVariables ?? []).map(({ id: _id, ...row }) => row);

  it('keeps :name segments in the URL and url.variable as path-variable rows', () => {
    const { collection, report } = importPostmanCollection(
      one({
        url: {
          raw: '{{base}}/users/:id/posts/:postId?x=1',
          variable: [
            { key: 'id', value: '42' },
            { key: 'postId', value: 7 },
          ],
          query: [{ key: 'x', value: '1' }],
        },
      })
    );
    const r = req(collection.items[0]);
    expect(r.url).toBe('{{base}}/users/:id/posts/:postId');
    expect(rows(r)).toEqual([
      { key: 'id', value: '42', enabled: true, description: undefined },
      { key: 'postId', value: '7', enabled: true, description: undefined },
    ]);
    expect(report.warnings).toEqual([]);
    expect(getPostmanSidecar(collection.items[0]!)).toBeUndefined();
  });

  it('never rewrites the URL: ports, {{vars}} and partial segments stay as written', () => {
    const { collection } = importPostmanCollection(
      one({
        url: {
          raw: 'http://localhost:8080/{{v}}/a:id/:id',
          variable: [{ key: 'id', value: '1' }],
        },
      })
    );
    expect(req(collection.items[0]).url).toBe('http://localhost:8080/{{v}}/a:id/:id');
  });

  it('models empty values, descriptions, disabled rows and v2.0 `id` names without loss', () => {
    const variable = [
      { key: 'id', value: '' },
      { key: 'org', value: 'acme', description: 'Organisation slug' },
      { id: 'legacy', value: 'v', disabled: true },
    ];
    const { collection, report } = importPostmanCollection(
      one({ url: { raw: 'https://x.example.com/:org/:id/:legacy', variable } })
    );
    const r = req(collection.items[0]);
    expect(r.url).toBe('https://x.example.com/:org/:id/:legacy');
    expect(rows(r)).toEqual([
      { key: 'id', value: '', enabled: true, description: undefined },
      { key: 'org', value: 'acme', enabled: true, description: 'Organisation slug' },
      { key: 'legacy', value: 'v', enabled: false, description: undefined },
    ]);
    expect(report.warnings).toEqual([]);
    expect(getPostmanSidecar(collection.items[0]!)).toBeUndefined();
  });

  it('a malformed entry is reported and the raw list kept; a secret row is value-less', () => {
    const variable = [{ key: 'tok', value: 'PLAIN', type: 'secret' }, 'junk'];
    const { collection, report } = importPostmanCollection(
      one({ url: { raw: 'https://x.example.com/:tok', variable } })
    );
    const r = req(collection.items[0]);
    expect(r.pathVariables).toMatchObject([{ key: 'tok', value: '', secret: true }]);
    expect(JSON.stringify(r)).not.toContain('PLAIN');
    expect(getPostmanSidecar(collection.items[0]!)?.urlVariable).toEqual(variable);
    expect(constructs(report.warnings)).toEqual(
      expect.arrayContaining(['path-variables', 'secret-variable'])
    );
  });

  it('keeps the fragment whether or not there is a query', () => {
    const url = (u: string) => req(importPostmanCollection(one({ url: u })).collection.items[0]);
    expect(url('https://x.example.com/p#frag').url).toBe('https://x.example.com/p#frag');
    const withQuery = url('https://x.example.com/p?a=1#frag');
    expect(withQuery.url).toBe('https://x.example.com/p#frag');
    expect(withQuery.params.map((p) => [p.key, p.value])).toEqual([['a', '1']]);
  });

  describe('v2 gaps closed (descriptions, settings, events, form parts, aws)', () => {
    it('keeps request descriptions (item first, then request) and folder descriptions', () => {
      const { collection } = importPostmanCollection({
        info: { name: 'C', schema: V21 },
        item: [
          {
            name: 'F',
            description: 'folder doc',
            item: [
              {
                name: 'A',
                description: 'item doc',
                request: { url: 'https://x', description: 'r' },
              },
              { name: 'B', request: { url: 'https://x', description: { content: 'req doc' } } },
            ],
          },
        ],
      });
      const folder = collection.items[0]!;
      expect(getPostmanSidecar(folder)?.description).toBe('folder doc');
      expect(req(folder.items?.[0]).description).toBe('item doc');
      expect(req(folder.items?.[1]).description).toBe('req doc');
    });

    it('applies protocolProfileBehavior as request settings and keeps the unmapped rest', () => {
      const { collection, report } = importPostmanCollection(
        one(
          {},
          {
            protocolProfileBehavior: {
              strictSSL: false,
              maxRedirects: 3,
              disableUrlEncoding: true,
              disableBodyPruning: true,
            },
          }
        )
      );
      const item = collection.items[0]!;
      expect(req(item).settings).toEqual({
        verifySsl: false,
        maxRedirects: 3,
        encodeUrlAutomatically: false,
      });
      expect(getPostmanSidecar(item)?.protocolProfileBehavior).toEqual({
        disableBodyPruning: true,
      });
      expect(report.warnings).toContainEqual(
        expect.objectContaining({ kind: 'security-downgrade', setting: 'strictSSL' })
      );
      expect(constructs(report.warnings)).toContain('protocol-profile-behavior');
    });

    it('never runs a disabled event; it is kept for reference', () => {
      const disabled = { listen: 'test', disabled: true, script: { exec: ['pm.test("off")'] } };
      const { collection, report } = importPostmanCollection(one({}, { event: [disabled] }));
      const item = collection.items[0]!;
      expect(req(item).testScript).toBeUndefined();
      expect(getPostmanSidecar(item)?.event).toEqual([disabled]);
      expect(constructs(report.warnings)).toEqual(['extra-events']);
    });

    it('keeps form-data part content types', () => {
      const { collection } = importPostmanCollection(
        one({
          method: 'POST',
          body: {
            mode: 'formdata',
            formdata: [{ key: 'meta', value: '{}', type: 'text', contentType: 'application/json' }],
          },
        })
      );
      expect(req(collection.items[0]).body.formData?.[0]).toMatchObject({
        key: 'meta',
        contentType: 'application/json',
      });
    });

    const awsRequest = (...options: Array<{ key: string; value: string }>) =>
      importPostmanCollection(
        one({
          auth: {
            type: 'awsv4',
            awsv4: [
              { key: 'accessKey', value: 'AK' },
              { key: 'secretKey', value: 'SK' },
              { key: 'region', value: 'us-east-1' },
              { key: 'service', value: 's3' },
              ...options,
            ],
          },
        })
      );

    it('imports the session token of temporary AWS credentials, and exports it again', () => {
      const { collection, report } = awsRequest({ key: 'sessionToken', value: 'ST' });
      const item = collection.items[0]!;
      expect(req(item).auth).toEqual({
        type: 'aws-signature',
        awsSignature: {
          accessKey: 'AK',
          secretKey: 'SK',
          sessionToken: 'ST',
          region: 'us-east-1',
          service: 's3',
        },
      });
      expect(report.warnings).toEqual([]);
      expect(getPostmanSidecar(item)?.auth).toBeUndefined();
      const again = importPostmanCollection(exportPostmanV21(collection).collection);
      expect(req(again.collection.items[0]!).auth).toEqual(req(item).auth);
    });

    it('reports AWS query-string signing instead of dropping it, and keeps it for export', () => {
      const { collection, report } = awsRequest({ key: 'addAuthDataToQuery', value: 'true' });
      const item = collection.items[0]!;
      expect(constructs(report.warnings)).toEqual(['awsv4-options']);
      expect(getPostmanSidecar(item)?.auth).toEqual({
        type: 'awsv4',
        awsv4: [{ key: 'addAuthDataToQuery', value: 'true' }],
      });
    });
  });
});
