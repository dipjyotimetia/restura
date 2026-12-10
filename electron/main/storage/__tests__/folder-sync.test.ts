import { describe, expect, it } from 'vitest';
import { mergeSyncedFile, parseSyncDocument, resolveSyncedContent } from '../folder-sync';

const request = (url: string, headers: Array<{ name: string; value: string }>) =>
  [
    'info:',
    '  type: http',
    '  name: Users',
    'http:',
    '  method: GET',
    `  url: ${url}`,
    '  headers:',
    ...headers.flatMap((h) => [`    - name: ${h.name}`, `      value: "${h.value}"`]),
    '',
  ].join('\n');

const BASE = request('https://a.test/users', [{ name: 'X-A', value: '1' }]);

describe('mergeSyncedFile', () => {
  it('auto-merges edits to different rows (keyed header merge)', () => {
    const local = request('https://a.test/users', [
      { name: 'X-A', value: '1' },
      { name: 'X-Local', value: 'l' },
    ]);
    const incoming = request('https://b.test/users', [
      { name: 'X-A', value: '1' },
      { name: 'X-Remote', value: 'r' },
    ]);
    const merged = mergeSyncedFile({
      path: 'get.yml',
      base: parseSyncDocument('get.yml', BASE),
      local,
      incoming,
    });
    expect(merged.status).toBe('clean');
    expect(merged.status === 'clean' && merged.content).toMatchInlineSnapshot(`
      "info:
        type: "http"
        name: "Users"
      http:
        method: "GET"
        url: "https://b.test/users"
        headers:
          - name: "X-A"
            value: "1"
          - name: "X-Local"
            value: "l"
          - name: "X-Remote"
            value: "r"
      "
    `);
  });

  it('reports structured conflicts when both sides edit the same field', () => {
    const merged = mergeSyncedFile({
      path: 'get.yml',
      base: parseSyncDocument('get.yml', BASE),
      local: request('https://local.test', [{ name: 'X-A', value: '1' }]),
      incoming: request('https://remote.test', [{ name: 'X-A', value: '1' }]),
    });
    expect(merged.status).toBe('conflict');
    if (merged.status !== 'conflict') return;
    expect(merged.kind).toBe('request');
    expect(merged.structured.conflicts).toMatchInlineSnapshot(`
      [
        {
          "base": {
            "present": true,
            "value": "https://a.test/users",
          },
          "incoming": {
            "present": true,
            "value": "https://remote.test",
          },
          "local": {
            "present": true,
            "value": "https://local.test",
          },
          "path": "/http/url",
        },
      ]
    `);
  });

  it('identical sides are clean without parsing', () => {
    expect(
      mergeSyncedFile({ path: 'x.yml', base: undefined, local: 'a: [', incoming: 'a: [' })
    ).toEqual({ status: 'clean', content: 'a: [' });
  });

  it('unparseable or non-OpenCollection files are unsupported, never merged', () => {
    expect(
      mergeSyncedFile({ path: 'x.yml', base: undefined, local: 'a: 1', incoming: 'a: [' }).status
    ).toBe('unsupported');
  });

  it('blanks credentials in the merged file (redacting write path)', () => {
    const local = request('https://a.test/users', [
      { name: 'X-A', value: '1' },
      { name: 'Authorization', value: 'Bearer s3cret' },
    ]);
    const merged = mergeSyncedFile({
      path: 'get.yml',
      base: parseSyncDocument('get.yml', BASE),
      local,
      incoming: BASE,
    });
    expect(merged.status === 'clean' && merged.content).not.toContain('s3cret');
  });
});

describe('resolveSyncedContent', () => {
  it('validates and redacts user-resolved content', () => {
    const resolved = resolveSyncedContent(
      'get.yml',
      'request',
      request('https://a.test', [{ name: 'Authorization', value: 'Bearer s3cret' }])
    );
    expect(resolved).not.toContain('s3cret');
    expect(resolved).toContain('https://a.test');
  });

  it('rejects content that is not a valid OpenCollection file', () => {
    expect(() => resolveSyncedContent('get.yml', 'request', 'nope: [')).toThrow(/Invalid YAML/);
  });
});
