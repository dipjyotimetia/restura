import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseArazzoDocument, parseStructuredText, serializeArazzo } from '../document';
import { validateArazzoDocument } from '../validate';
import { FIXTURES, fixtureText } from './helpers';

const arazzoFixtures = readdirSync(FIXTURES).filter((name) => /arazzo\.yaml$/.test(name));

describe('Arazzo document parsing', () => {
  it('parses YAML and JSON descriptions', () => {
    const yaml = parseArazzoDocument(
      'arazzo: 1.0.1\ninfo: {title: t, version: "1"}\nsourceDescriptions: []\nworkflows: []\n'
    );
    expect(yaml.arazzo).toBe('1.0.1');
    const json = parseArazzoDocument(
      '{"arazzo":"1.1.0","info":{"title":"t","version":"1"},"sourceDescriptions":[],"workflows":[]}'
    );
    expect(json.arazzo).toBe('1.1.0');
  });

  it('rejects documents that are not Arazzo', () => {
    expect(() => parseArazzoDocument('openapi: 3.1.0\n')).toThrow(/Not an Arazzo description/);
    expect(() => parseArazzoDocument('arazzo: [')).toThrow(/not valid YAML or JSON/);
  });

  it('rejects prototype-polluting keys', () => {
    expect(() =>
      parseArazzoDocument('{"arazzo":"1.0.0","info":{"__proto__":{"polluted":true}}}')
    ).toThrow(/forbidden key '__proto__'/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('keeps unsupported constructs and extensions in the stored document', () => {
    const doc = parseArazzoDocument(fixtureText('bnpl-arazzo.yaml'));
    const text = serializeArazzo(doc, 'yaml');
    expect(text).toContain('$[?count(@.products) > 0]');
  });
});

describe('Arazzo export round trip', () => {
  it.each(arazzoFixtures)('%s: import → export → import is lossless (YAML and JSON)', (name) => {
    const first = parseArazzoDocument(fixtureText(name));
    for (const format of ['yaml', 'json'] as const) {
      const second = parseArazzoDocument(serializeArazzo(first, format));
      expect(second).toEqual(first);
      expect(validateArazzoDocument(second)).toEqual(validateArazzoDocument(first));
    }
  });
});

describe('hostile YAML', () => {
  it('refuses nested aliases (billion laughs) before walking them', () => {
    const levels = ['a: &a [x, x, x, x, x, x, x, x, x, x]'];
    for (let level = 1; level < 9; level += 1) {
      const prev = String.fromCharCode(96 + level);
      const name = String.fromCharCode(97 + level);
      levels.push(`${name}: &${name} [${Array(10).fill(`*${prev}`).join(', ')}]`);
    }
    const started = Date.now();
    expect(() => parseStructuredText(levels.join('\n'), 'doc')).toThrow('YAML alias');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('still accepts a scalar alias', () => {
    expect(parseStructuredText('a: &v hello\nb: *v', 'doc')).toEqual({ a: 'hello', b: 'hello' });
  });
});
