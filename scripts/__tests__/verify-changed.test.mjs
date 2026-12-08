import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureExcerpt, planSteps } from '../verify-changed.mjs';

const all = () => true;
const names = (plan) => plan.steps.map((s) => s.name);

test('docs-only changes plan nothing', () => {
  const plan = planSteps(['README.md', 'docs/adr/0001-x.md'], all);
  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.manual, []);
});

test('renderer source runs lint, types, related tests and boundaries, cheap first', () => {
  const plan = planSteps(['src/features/http/lib/a.ts'], all);
  assert.deepEqual(names(plan), [
    'lint (changed files)',
    'type-check:related',
    'vitest related (tests importing changed sources)',
    'architecture:check',
  ]);
  const related = plan.steps[2];
  assert.ok(related.command.includes('related'));
  assert.ok(related.command.includes('src/features/http/lib/a.ts'));
});

test('changed test files run directly, not through related', () => {
  const plan = planSteps(['shared/protocol/x.test.ts'], all);
  const step = plan.steps.find((s) => s.name === 'vitest (changed tests)');
  assert.ok(step);
  assert.deepEqual(step.command.slice(-1), ['shared/protocol/x.test.ts']);
  assert.equal(
    plan.steps.some((s) => s.name.startsWith('vitest related')),
    false
  );
});

test('deleted files still type-check (importers break) but are not linted or tested', () => {
  const plan = planSteps(['src/lib/gone.ts'], () => false);
  assert.deepEqual(names(plan), ['type-check:related', 'architecture:check']);
  assert.ok(plan.steps[0].command.includes('src/lib/gone.ts'));
});

test('cli, scripts and harness changes run their own suites', () => {
  const plan = planSteps(
    ['cli/src/runner/executors/http.ts', 'scripts/foo.mjs', '.claude/hooks/x.mjs'],
    all
  );
  const n = names(plan);
  assert.ok(n.includes('cli tests'));
  assert.ok(n.includes('tooling tests'));
  assert.ok(n.includes('agent harness tests'));
  // cli/ is not in the root vitest config: no related step for it
  assert.equal(
    plan.steps.some(
      (s) =>
        s.name.startsWith('vitest related') &&
        s.command.includes('cli/src/runner/executors/http.ts')
    ),
    false
  );
});

test('protocol, electron and UI changes add manual items', () => {
  const plan = planSteps(
    ['shared/protocol/sse.ts', 'electron/main/main.ts', 'src/components/A.tsx'],
    all
  );
  assert.equal(plan.manual.length, 3);
  assert.ok(plan.manual.some((m) => m.includes('electron:smoke:unpacked')));
  assert.ok(plan.manual.some((m) => m.includes('restura-parity-checker')));
  assert.ok(plan.manual.some((m) => m.startsWith('UI:')));
});

test('capability changes run the capabilities check', () => {
  const plan = planSteps(['src/lib/shared/capabilities.ts'], all);
  assert.ok(names(plan).includes('capabilities:check'));
});

test('editing the checks themselves is flagged', () => {
  const plan = planSteps(['REVIEW.md', 'scripts/verify-changed.mjs', 'src/a.ts'], all);
  assert.deepEqual(plan.selfModifying, ['REVIEW.md', 'scripts/verify-changed.mjs']);
});

test('failure excerpt leads with the failing lines, not a tail of passes', () => {
  const out = ['ok 1 - a', 'not ok 2 - b', ...Array.from({ length: 100 }, (_, i) => `ok ${i + 3}`)];
  const excerpt = failureExcerpt(out.join('\n')).split('\n');
  assert.equal(excerpt[0], 'not ok 2 - b');
  assert.ok(excerpt.length < 20);
});
