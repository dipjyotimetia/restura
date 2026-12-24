import { describe, expect, it } from 'vitest';
import { detectImportFormat, detectRemoteFormat } from '../import-dialog-data';

describe('detectImportFormat', () => {
  it('detects by file name', () => {
    expect(detectImportFormat('{}', 'traffic.har')).toBe('har');
    expect(detectImportFormat('meta {}', 'Get.bru')).toBe('bruno');
    expect(detectImportFormat('GET https://x', 'api.http')).toBe('http');
  });

  it('detects by contents', () => {
    expect(detectImportFormat(JSON.stringify({ log: { entries: [] } }), 'capture.json')).toBe(
      'har'
    );
    expect(detectImportFormat('opencollection: 1.0.0\ninfo:\n  name: X\n', 'c.yaml')).toBe(
      'opencollection'
    );
    expect(detectImportFormat(JSON.stringify({ openapi: '3.1.0' }), 'spec.json')).toBe('openapi');
    expect(
      detectImportFormat(JSON.stringify({ info: { schema: 'postman' }, item: [] }), 'p.json')
    ).toBe('postman');
    expect(detectImportFormat(JSON.stringify({ _type: 'export', resources: [] }), 'i.json')).toBe(
      'insomnia'
    );
  });

  it.each(['environment', 'globals'])('detects a Postman %s file', (scope) => {
    const file = { id: '1', name: 'Dev', values: [], _postman_variable_scope: scope };
    expect(detectImportFormat(JSON.stringify(file), 'dev.json')).toBe('postman');
  });

  it('detects a Hoppscotch environment', () => {
    const file = { v: 1, name: 'Dev', variables: [{ key: 'host', value: 'x', secret: false }] };
    expect(detectImportFormat(JSON.stringify(file), 'dev.json')).toBe('hoppscotch');
  });

  it('does not call a local file a remote import', () => {
    expect(() => detectImportFormat('just some words', 'notes.txt')).toThrow(
      'The format of this file could not be detected.'
    );
  });

  it('prefers structural YAML over the .http text heuristic', () => {
    const spec = [
      'openapi: 3.0.0',
      'info:',
      '  title: Pets',
      '  description: |',
      '    ### Quick start',
      '    GET https://api.example.com/pets',
      'paths: {}',
      '',
    ].join('\n');
    expect(detectImportFormat(spec, 'spec.yaml')).toBe('openapi');
  });

  it('still detects extension-less .http text by contents', () => {
    expect(detectImportFormat('### List\nGET https://x/pets\nAccept: */*\n', 'requests.txt')).toBe(
      'http'
    );
    expect(detectImportFormat('GET https://x/pets\n', 'requests.txt')).toBe('http');
  });

  it('rejects unsupported files', () => {
    expect(() => detectImportFormat(JSON.stringify({ hello: 1 }), 'x.json')).toThrow(
      /not a supported/
    );
    expect(() => detectImportFormat(JSON.stringify([]), 'x.json')).toThrow(/not a supported/);
    expect(() => detectImportFormat(JSON.stringify([{ hello: 1 }]), 'x.json')).toThrow(
      /not a supported/
    );
  });

  it('detects a Hoppscotch "export all collections" array (I6)', () => {
    const exportAll = [
      { v: 2, name: 'Petstore', folders: [], requests: [], auth: { authType: 'inherit' } },
      { v: 2, name: 'Billing', folders: [], requests: [] },
    ];
    expect(detectImportFormat(JSON.stringify(exportAll), 'hoppscotch-collections.json')).toBe(
      'hoppscotch'
    );
  });
});

describe('detectRemoteFormat', () => {
  it('still refuses HAR from a URL', () => {
    expect(() => detectRemoteFormat('{}', 'https://example.com/traffic.har')).toThrow(
      /not a supported/
    );
    expect(detectRemoteFormat(JSON.stringify({ openapi: '3.0.0' }), 'https://x.dev/spec')).toBe(
      'openapi'
    );
  });
});
