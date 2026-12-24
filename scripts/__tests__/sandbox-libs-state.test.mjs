import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { sandboxLibsBuildReason } from '../sandbox-libs-state.mjs';

test('the library bundle is rebuilt when it is missing or older than a source', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'restura-libs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = (name, seconds) => {
    const full = path.join(root, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, '');
    utimesSync(full, seconds, seconds);
  };
  file('scripts/build-sandbox-libs.mjs', 100);
  file('scripts/sandbox-shims/buffer.js', 100);
  assert.equal(sandboxLibsBuildReason(root), 'first-time build');
  file('shared/scripts/sandbox-libraries/bundle.generated.ts', 200);
  assert.equal(sandboxLibsBuildReason(root), null);
  file('scripts/sandbox-shims/buffer.js', 300);
  assert.equal(sandboxLibsBuildReason(root), 'its sources changed');
});
