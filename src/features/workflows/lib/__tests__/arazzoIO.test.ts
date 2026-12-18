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
});
