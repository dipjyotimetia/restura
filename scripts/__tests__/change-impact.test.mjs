import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { APP_INPUTS, classifyChanges, PACK_INPUTS } from '../change-impact.mjs';
import { planSteps } from '../verify-changed.mjs';

test('collection stores and backup code select app E2E and pack smoke on their own', () => {
  for (const file of [
    'src/store/useCollectionStore.ts',
    'src/lib/shared/persistence/backup.ts',
    'src/features/sync/s3SyncService.ts',
    'shared/sync/engine.ts',
  ]) {
    assert.equal(classifyChanges([file]).app, true, file);
    assert.equal(classifyChanges([file]).pack, true, file);
  }
});

test('every single-file input still exists, so a rename cannot silently skip E2E', () => {
  for (const file of [...APP_INPUTS, ...PACK_INPUTS]) {
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), file);
  }
  assert.equal(classifyChanges(['vite.config.mts']).app, true);
});

test('docs-only changes stay cheap and dependency changes still select pack smoke', () => {
  assert.deepEqual(classifyChanges(['docs/ARCHITECTURE.md', 'docs-site/package-lock.json']), {
    app: false,
    pack: false,
    parity: false,
  });
  assert.deepEqual(classifyChanges(['package-lock.json']), {
    app: false,
    pack: true,
    parity: false,
  });
});

test('deleted sync code still carries the parity reminder in the local plan', () => {
  const plan = planSteps(['shared/sync/engine.ts'], () => false);
  assert.ok(plan.manual.some((message) => message.startsWith('Parity:')));
});

test('CI entry point reads NUL-delimited paths without breaking on whitespace', () => {
  const script = new URL('../change-impact.mjs', import.meta.url);
  const output = execFileSync(process.execPath, [fileURLToPath(script)], {
    input: 'docs/old path.ts\0src/store/new path.ts\0',
    encoding: 'utf8',
  });
  assert.equal(output, 'app=true\npack=true\n');
});
