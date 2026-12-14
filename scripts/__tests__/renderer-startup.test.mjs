import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { measureRendererStartup } from '../renderer-startup.mts';

test('counts transitive static JS once, excluding lazy and external chunks', () => {
  const entry = { code: 'entry', imports: ['a', 'b', 'external'], dynamicImports: ['lazy'] };
  const a = { code: 'naïve', imports: ['b'] };
  const b = { code: 'shared', imports: ['a'] };
  const lazy = { code: 'lazy content', imports: [] };
  const graph = new Map([
    ['entry', entry],
    ['a', a],
    ['b', b],
    ['lazy', lazy],
  ]);
  assert.deepEqual(measureRendererStartup(graph, 'entry'), {
    chunks: 3,
    rawBytes: [entry, a, b].reduce((sum, file) => sum + Buffer.byteLength(file.code), 0),
    gzipBytes: [entry, a, b].reduce((sum, file) => sum + gzipSync(file.code).byteLength, 0),
  });
});

test('does not report a missing entry as a zero-byte startup', () => {
  assert.throws(() => measureRendererStartup(new Map(), 'missing'), /Missing renderer entry/);
});
