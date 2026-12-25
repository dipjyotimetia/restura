import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { importOpenCollection } from '../importers/opencollection';

const FIXTURES = 'tests/fixtures/opencollection';

describe('importOpenCollection', () => {
  it('imports a parsed bundled OpenCollection document', () => {
    const raw = readFileSync(`${FIXTURES}/simple-http.yaml`, 'utf8');
    const data = load(raw);
    const result = importOpenCollection(data);
    expect(result.collection.name).toBe('Simple HTTP Demo');
    expect(result.collection.items.length).toBe(1);
    expect(result.collection.items[0]?.type).toBe('request');
    expect(result.warnings).toEqual([]);
  });

  it('downgrades a non-sendable method to GET with a warning instead of rejecting (#857)', () => {
    const http = (name: string, method: string) => ({
      info: { type: 'http', name },
      http: { method, url: 'https://example.com' },
    });
    const result = importOpenCollection({
      opencollection: '1.0.0',
      info: { name: 'Methods' },
      items: [
        http('Bad', 'GET /x'),
        http('Tunnel', 'connect'),
        http('Ext', 'propFind'),
        http('Known', 'post'),
      ],
    });
    const methods = result.collection.items.map(
      (i) => i.request?.type === 'http' && i.request.method
    );
    expect(methods).toEqual(['GET', 'GET', 'propFind', 'POST']);
    expect(result.warnings).toEqual([
      { kind: 'unsupported-method', method: 'GET /X', requestName: 'Bad' },
      { kind: 'unsupported-method', method: 'CONNECT', requestName: 'Tunnel' },
    ]);
  });

  it('throws a readable error on invalid input', () => {
    expect(() => importOpenCollection({ opencollection: '1.0.0', info: {} })).toThrow(
      /Invalid OpenCollection document/
    );
  });

  it('imports the multi-protocol fixture and surfaces SSE from extensions', () => {
    const raw = readFileSync(`${FIXTURES}/multi-protocol.yaml`, 'utf8');
    const data = load(raw);
    const result = importOpenCollection(data);
    const types = result.collection.items.map((i) => i.request?.type ?? `folder:${i.name}`);
    expect(types).toContain('http');
    expect(types).toContain('grpc');
    expect(types).toContain('sse');
  });

  it('materializes scripts and surfaces warnings for after-response/hooks', () => {
    const data = {
      opencollection: '1.0.0',
      info: { name: 'Scripted' },
      items: [
        {
          info: { type: 'http', name: 'With Pre + Test' },
          http: { method: 'GET', url: 'https://example.com' },
          runtime: {
            scripts: [
              { type: 'before-request', code: 'console.log("pre")' },
              { type: 'tests', code: 'pm.test("ok", () => {})' },
              { type: 'after-response', code: '/* dropped */' },
              { type: 'hooks', code: '/* dropped */' },
            ],
          },
        },
      ],
    };
    const result = importOpenCollection(data);
    const req = result.collection.items[0]?.request as
      | { preRequestScript?: string; testScript?: string }
      | undefined;
    expect(req?.preRequestScript).toBe('console.log("pre")');
    expect(req?.testScript).toBe('pm.test("ok", () => {})');
    const dropped = result.warnings.filter((w) => w.kind === 'unrecognized-script-type');
    expect(dropped.length).toBe(2);
  });

  it('extracts additional environments beyond the first', () => {
    const data = {
      opencollection: '1.0.0',
      info: { name: 'Multi-Env' },
      config: {
        environments: [
          { name: 'dev', variables: [{ name: 'HOST', value: 'http://localhost' }] },
          { name: 'staging', variables: [{ name: 'HOST', value: 'https://staging.example' }] },
          { name: 'prod', variables: [{ name: 'HOST', value: 'https://example.com' }] },
        ],
      },
      items: [],
    };
    const result = importOpenCollection(data);
    expect(result.collection.variables?.[0]?.key).toBe('HOST'); // first env merged into Collection.variables (back-compat)
    expect(result.environments?.length).toBe(2); // staging + prod become standalone envs
    expect(result.environments?.map((e) => e.name)).toEqual(['staging', 'prod']);
  });

  it('gives same-named environments their own ids and cuts self/looping extends', () => {
    const result = importOpenCollection({
      opencollection: '1.0.0',
      info: { name: 'Env tree' },
      items: [],
      config: {
        environments: [
          { name: 'default' },
          { name: 'qa' },
          { name: 'qa' },
          { name: 'self', extends: 'self' },
          { name: 'a', extends: 'b' },
          { name: 'b', extends: 'a' },
        ],
      },
    });
    const envs = result.environments ?? [];
    expect(envs).toHaveLength(5);
    expect(new Set(envs.map((e) => e.id)).size).toBe(5);
    expect(envs.find((e) => e.name === 'self')?.parentId).toBeUndefined();
    const a = envs.find((e) => e.name === 'a');
    const b = envs.find((e) => e.name === 'b');
    // Exactly one link of the a <-> b loop survives.
    expect([a?.parentId, b?.parentId].filter(Boolean)).toHaveLength(1);
  });

  it('keeps malformed private metadata inert while preserving portable hierarchy data', () => {
    const result = importOpenCollection({
      opencollection: '1.0.0',
      info: { name: 'Portable hierarchy' },
      items: [],
      config: {
        environments: [{ name: 'default' }, { name: 'Orphan', extends: 'missing-parent' }],
      },
      extensions: {
        'x-restura-private-variables': [
          {},
          { environment: 'unknown', names: ['IGNORED'] },
          { environment: 'default', names: [42, 'TOKEN', 'TOKEN'] },
        ],
      },
    });

    expect(result.environments).toEqual([
      expect.objectContaining({ name: 'Orphan', collectionId: result.collection.id }),
    ]);
    expect(result.collection.variables).toEqual([
      expect.objectContaining({ key: 'TOKEN', value: '', private: true }),
    ]);
  });

  it('keeps non-secret vars and preserves secret vars value-less in additional environments', () => {
    const data = {
      opencollection: '1.0.0',
      info: { name: 'Secret-Env' },
      config: {
        environments: [
          { name: 'dev', variables: [{ name: 'HOST', value: 'http://localhost' }] },
          {
            name: 'prod',
            variables: [
              { name: 'HOST', value: 'https://example.com', secret: false },
              { name: 'API_KEY', value: 'should-not-leak', secret: true },
            ],
          },
        ],
      },
      items: [],
    };
    const result = importOpenCollection(data);
    const prod = result.environments?.find((e) => e.name === 'prod');
    // secret:false must NOT be dropped (regression: `'secret' in v` dropped it)
    const host = prod?.variables.find((v) => v.key === 'HOST');
    expect(host?.value).toBe('https://example.com');
    // secret:true var is preserved as a value-less flagged entry, not leaked, not dropped
    const apiKey = prod?.variables.find((v) => v.key === 'API_KEY');
    expect(apiKey).toBeDefined();
    expect(apiKey?.value).toBe('');
    expect(apiKey?.secret).toBe(true);
  });
});

describe('OpenCollection default headers', () => {
  it('puts collection and folder headers on the requests below, closest first', () => {
    const http = (name: string, headers?: unknown) => ({
      info: { type: 'http', name },
      http: { method: 'GET', url: 'http://h/', ...(headers ? { headers } : {}) },
    });
    const doc = {
      opencollection: '1.0.0',
      info: { name: 'Defaults' },
      request: {
        headers: [
          { name: 'X-Team', value: 'core' },
          { name: 'X-Off', value: '1', disabled: true },
        ],
      },
      items: [
        http('Root'),
        {
          info: { type: 'folder', name: 'F' },
          request: { headers: [{ name: 'x-team', value: 'folder' }] },
          items: [http('Inner'), http('Own', [{ name: 'X-TEAM', value: 'own' }])],
        },
      ],
    };
    const { collection } = importOpenCollection(doc);
    const headersOf = (item: (typeof collection.items)[number] | undefined) =>
      item?.request?.type === 'http' ? item.request.headers.map((h) => [h.key, h.value]) : null;
    expect(headersOf(collection.items[0])).toEqual([['X-Team', 'core']]);
    expect(collection.items[1]?.items?.map(headersOf)).toEqual([
      [['x-team', 'folder']],
      [['X-TEAM', 'own']],
    ]);
  });
});
