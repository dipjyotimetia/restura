/**
 * User scripts run in a Web Worker in the app (ADR 0015): one that never ends
 * would freeze the window anywhere else. Only the worker's own module may load
 * the sandbox engine; everything else in the renderer imports its types.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const src = path.resolve(__dirname, '../../src');
/** `export *` for older imports; nothing outside the tests loads it for its value. */
const COMPAT = 'features/scripts/lib/scriptExecutor.ts';
const ENGINE =
  /^(?:import|export)(?! type)[^;]*?from '([^']*(?:script-executor|scriptExecutor|run-script))';/gm;

it('no renderer module but the script worker loads the script sandbox', () => {
  const loaders = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => /\.tsx?$/.test(file) && !/__tests__|\.test\./.test(file))
    .filter((file) => {
      const text = readFileSync(path.join(src, file), 'utf8');
      return [...text.matchAll(ENGINE)].some(
        ([statement]) => !/^import \{(?:\s*type [^,}]+,?)+\s*\}/.test(statement)
      );
    });
  expect(loaders.sort()).toEqual([COMPAT, 'features/scripts/lib/worker/sandboxHost.ts']);
});
