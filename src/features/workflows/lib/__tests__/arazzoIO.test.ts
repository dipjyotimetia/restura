import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArazzoDocument } from '@shared/arazzo/document';
import { describe, expect, it } from 'vitest';
import { arazzoIssues, exportArazzo, isArazzoText, parseArazzoImport } from '../arazzoIO';

const FIXTURES = join(__dirname, '../../../../../shared/arazzo/__tests__/fixtures');
const file = (name: string) => ({ name, text: readFileSync(join(FIXTURES, name), 'utf8') });

describe('Arazzo import / export in the app', () => {
  it('imports the Arazzo file with the sources selected next to it', () => {
    const result = parseArazzoImport(
      [
        file('shop.openapi.yaml'),
        file('cross-protocol.arazzo.yaml'),
        file('shop-events.asyncapi.yaml'),
      ],
      'collection-1'
    );
    if (!result.ok) throw new Error(result.error);
    expect(result.stored.collectionId).toBe('collection-1');
    expect(Object.keys(result.stored.sources).sort()).toEqual(['shopApi', 'shopEvents']);
    expect(result.issues).toEqual([]);
  });

  it('reports sources that were not selected instead of failing', () => {
    const result = parseArazzoImport([file('cross-protocol.arazzo.yaml')], 'c');
    if (!result.ok) throw new Error(result.error);
    expect(result.issues.filter((issue) => issue.code === 'source-not-imported')).toHaveLength(2);
    expect(
      arazzoIssues(result.stored.document, result.stored.sources).some(
        (issue) => issue.severity === 'error'
      )
    ).toBe(true);
  });

  it('refuses a selection without an Arazzo description', () => {
    expect(parseArazzoImport([file('shop.openapi.yaml')], 'c')).toEqual({
      ok: false,
      error: 'None of the selected files is an Arazzo description.',
    });
    expect(isArazzoText('not: arazzo')).toBe(false);
  });

  it('exports YAML and JSON that re-import to the same document', () => {
    const result = parseArazzoImport([file('bnpl-arazzo.yaml'), file('bnpl-openapi.yaml')], 'c');
    if (!result.ok) throw new Error(result.error);
    for (const format of ['yaml', 'json'] as const) {
      const exported = exportArazzo(result.stored, format);
      expect(exported.fileName).toBe(`bnpl.arazzo.${format}`);
      expect(parseArazzoDocument(exported.text)).toEqual(result.stored.document);
    }
  });

  it('skips nested Arazzo sources and matches sources by file name', () => {
    const text = `arazzo: 1.1.0
info: { title: Nested, version: '1' }
sourceDescriptions:
  - name: inner
    url: ./inner.arazzo.yaml
    type: arazzo
  - name: api
    url: https://example.test/specs/api.yaml?v=2#top
    type: openapi
workflows:
  - workflowId: w
    steps:
      - stepId: s
        operationPath: '{$sourceDescriptions.api.url}#/paths/~1x/get'
`;
    const result = parseArazzoImport(
      [
        { name: 'nested.yaml', text },
        { name: 'api.yaml', text: 'openapi: 3.0.0\ninfo: { title: a, version: "1" }\npaths: {}' },
      ],
      'c'
    );
    if (!result.ok) throw new Error(result.error);
    expect(Object.keys(result.stored.sources)).toEqual(['api']);
    expect(result.stored.sources.api?.type).toBe('openapi');
    // A file name without an Arazzo stem exports under its own stem.
    expect(exportArazzo(result.stored, 'json')).toMatchObject({
      fileName: 'nested.arazzo.json',
      mimeType: 'application/json',
    });
    expect(exportArazzo({ ...result.stored, fileName: '.yaml' }, 'yaml')).toMatchObject({
      fileName: 'workflows.arazzo.yaml',
      mimeType: 'application/yaml',
    });
  });

  it('fails the import when a selected source file cannot be parsed', () => {
    const result = parseArazzoImport(
      [file('cross-protocol.arazzo.yaml'), { name: 'shop.openapi.yaml', text: 'a: [unclosed' }],
      'c'
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('shopApi');
  });

  it('reports no missing sources for a document that declares none', () => {
    const issues = arazzoIssues(
      { arazzo: '1.1.0', info: { title: 't', version: '1' }, workflows: [] } as never,
      {}
    );
    expect(issues.some((issue) => issue.code === 'source-not-imported')).toBe(false);
  });

  it('imports a document that names no sources, or a source without a URL', () => {
    const none = `arazzo: 1.1.0
info: { title: Bare, version: '1' }
workflows:
  - workflowId: w
    steps:
      - stepId: s
        operationPath: 'https://api.test/x'
`;
    const noSources = parseArazzoImport([{ name: 'bare.arazzo.yaml', text: none }], 'c');
    expect(noSources.ok ? noSources.stored.sources : noSources.error).toEqual({});

    const noUrl = none.replace(
      'workflows:',
      'sourceDescriptions:\n  - name: api\n    type: openapi\nworkflows:'
    );
    const result = parseArazzoImport([{ name: 'nourl.arazzo.yaml', text: noUrl }], 'c');
    expect(result.ok ? result.stored.sources : result.error).toEqual({});
  });
});
