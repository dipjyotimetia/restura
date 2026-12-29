import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildReporters, numericFlag, type RunOpts, registerRunCollectionCleanup } from '../run';
import { schemaDriftMode, splitSchemaDriftLevel } from '../runFlags';

const base: RunOpts = {
  bail: false,
  timeout: '30000',
  maxResponseSize: '50',
  allowLocalhost: false,
  retry: '0',
  retryOn: '',
};

describe('numericFlag', () => {
  it('reads --max-response-size as a whole number inside its range', () => {
    const range = { min: 1, max: 200, integer: true };
    expect(numericFlag('--max-response-size', '120', range)).toBe(120);
    expect(() => numericFlag('--max-response-size', '201', range)).toThrow(
      '--max-response-size must be <= 200, got: 201'
    );
    expect(() => numericFlag('--max-response-size', '0', range)).toThrow(/must be >= 1/);
    expect(() => numericFlag('--max-response-size', '1.5', range)).toThrow(/whole number/);
  });
});

describe('buildReporters', () => {
  it('refuses two file reporters that resolve to the same --output path', () => {
    expect(() => buildReporters({ ...base, reporter: 'json,junit', output: 'out.xml' })).toThrow(
      /json and junit would both write to out\.xml/
    );
  });

  it('refuses --reporter-output paths that collide', () => {
    expect(() =>
      buildReporters({
        ...base,
        reporter: 'json,html',
        reporterOutput: ['json=./r/a.out', 'html=r/a.out'],
      })
    ).toThrow(/would both write/);
  });

  it('allows distinct per-reporter paths and a non-file reporter beside --output', () => {
    expect(() =>
      buildReporters({
        ...base,
        reporter: 'json,junit',
        reporterOutput: ['json=a.json', 'junit=a.xml'],
      })
    ).not.toThrow();
    expect(() =>
      buildReporters({ ...base, reporter: 'live,junit', output: 'a.xml' })
    ).not.toThrow();
  });
});

describe('registerRunCollectionCleanup (share-link runs)', () => {
  it('removes the decrypted temp dir on Ctrl-C without pre-empting the cooperative cancel', () => {
    const dir = mkdtempSync(join(tmpdir(), 'restura-share-test-'));
    const file = join(dir, 'collection.yaml');
    writeFileSync(file, 'opencollection: 1.0.0');
    const proc = new EventEmitter() as EventEmitter & { exit: (code: number) => void };
    const exits: number[] = [];
    proc.exit = (code) => void exits.push(code);
    registerRunCollectionCleanup({ path: file, tempDir: dir }, proc as never);
    const cancelled: string[] = [];
    proc.on('SIGINT', () => void cancelled.push('SIGINT'));
    proc.emit('SIGINT', 'SIGINT');
    expect(existsSync(dir)).toBe(false);
    expect(cancelled).toEqual(['SIGINT']);
    expect(exits).toEqual([]);
  });

  it('registers nothing for a plain collection path', () => {
    const proc = new EventEmitter();
    registerRunCollectionCleanup({ path: './my-collection' }, proc as never);
    expect(proc.listenerCount('exit') + proc.listenerCount('SIGINT')).toBe(0);
  });
});

describe('--fail-on-schema-drift [level] (#1100)', () => {
  it('maps the bare flag to breaking, takes any, and refuses an unknown level', () => {
    expect(schemaDriftMode(undefined)).toBeUndefined();
    expect(schemaDriftMode(true)).toBe('breaking');
    expect(schemaDriftMode('breaking')).toBe('breaking');
    expect(schemaDriftMode('any')).toBe('any');
    expect(() => schemaDriftMode('all')).toThrow(/unknown level "all"/);
  });

  it('gives back a collection path that commander handed to the level', () => {
    expect(splitSchemaDriftLevel(undefined, './coll')).toEqual({
      collectionPath: './coll',
      failOnSchemaDrift: true,
    });
    expect(splitSchemaDriftLevel('./coll', 'any')).toEqual({
      collectionPath: './coll',
      failOnSchemaDrift: 'any',
    });
    // A level with no collection stays a level (the run then asks for one).
    expect(splitSchemaDriftLevel(undefined, 'any')).toEqual({
      collectionPath: undefined,
      failOnSchemaDrift: 'any',
    });
    // With a collection given, an unknown level is still refused later.
    expect(splitSchemaDriftLevel('./coll', 'all').failOnSchemaDrift).toBe('all');
  });
});
