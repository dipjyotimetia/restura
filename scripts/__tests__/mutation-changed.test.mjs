import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changedLines,
  findTests,
  formatSurvivors,
  isMutable,
  markChanged,
  runsInRootConfig,
  score,
  survivors,
  vitestConfigSource,
} from '../mutation-changed.mjs';

test('isMutable keeps shared product sources and drops tests, types and generated files', () => {
  assert.equal(isMutable('shared/protocol/binary.ts'), true);
  assert.equal(isMutable('shared/protocol/binary.test.ts'), false);
  assert.equal(isMutable('shared/protocol/auth-encoding.property.test.ts'), false);
  assert.equal(isMutable('shared/protocol/__tests__/helper.ts'), false);
  assert.equal(isMutable('shared/types/scripts.ts'), false);
  assert.equal(isMutable('shared/scripts/sandbox-libraries/bundle.generated.ts'), false);
  assert.equal(isMutable('shared/x.d.ts'), false);
  assert.equal(isMutable('src/features/http/lib/x.ts'), false);
  assert.equal(isMutable('shared/README.md'), false);
});

test('findTests matches sibling tests by stem and any test importing the module', () => {
  const tests = [
    { path: 'shared/protocol/binary.test.ts', text: '' },
    { path: 'shared/protocol/__tests__/binary.edges.test.ts', text: '' },
    {
      path: 'shared/import/__tests__/remote.test.ts',
      text: "import { x } from '../../protocol/binary';",
    },
    { path: 'tests/contract.test.ts', text: "import x from '@shared/protocol/binary.js';" },
    { path: 'shared/protocol/binary-extra.test.ts', text: '' },
    { path: 'shared/protocol/other.test.ts', text: "import { y } from './binary-extra';" },
  ];
  assert.deepEqual(findTests(['shared/protocol/binary.ts'], tests), [
    'shared/import/__tests__/remote.test.ts',
    'shared/protocol/__tests__/binary.edges.test.ts',
    'shared/protocol/binary.test.ts',
    'tests/contract.test.ts',
  ]);
});

const report = {
  files: {
    '/repo/shared/a.ts': {
      mutants: [
        { status: 'Killed', mutatorName: 'X', location: { start: { line: 1, column: 1 } } },
        { status: 'Timeout', mutatorName: 'X', location: { start: { line: 2, column: 1 } } },
        {
          status: 'Survived',
          mutatorName: 'EqualityOperator',
          replacement: 'a <= b',
          location: { start: { line: 9, column: 3 } },
        },
        {
          status: 'NoCoverage',
          mutatorName: 'BlockStatement',
          replacement: '{}',
          location: { start: { line: 4, column: 2 } },
        },
        { status: 'CompileError', mutatorName: 'X', location: { start: { line: 5, column: 1 } } },
      ],
    },
  },
};

test('survivors lists Survived and NoCoverage sorted by position, relative to the root', () => {
  const list = survivors(report, '/repo');
  assert.deepEqual(
    list.map((s) => `${s.file}:${s.line} ${s.status}`),
    ['shared/a.ts:4 NoCoverage', 'shared/a.ts:9 Survived']
  );
});

test('score counts killed and timeout over valid mutants, ignoring compile errors', () => {
  assert.equal(score(report), 50);
  assert.equal(score({ files: {} }), null);
});

test('formatSurvivors splits blocking from context survivors and names skipped files', () => {
  const marked = markChanged(survivors(report, '/repo'), { 'shared/a.ts': new Set([9]) });
  const md = formatSurvivors(marked, 50, ['shared/z.ts']);
  assert.match(md, /On lines this branch changed \(1, blocking\)\n- `shared\/a\.ts:9:3`/);
  assert.match(md, /On unchanged lines \(1, context only\)/);
  assert.match(md, /--files shared\/z\.ts/);
  assert.match(md, /mutation score 50%/);
  assert.match(md, /`shared\/a\.ts:9:3` EqualityOperator: `a <= b`/);
  assert.match(md, /no test reaches this line/);
});

test('vitestConfigSource keeps the root projects, each narrowed to the selected tests', () => {
  const src = vitestConfigSource(['shared/a.test.ts', 'src/b.test.tsx']);
  assert.match(src, /const selected = \["shared\/a\.test\.ts","src\/b\.test\.tsx"\]/);
  assert.match(src, /matchesGlob/);
  assert.doesNotMatch(src, /environment: 'node'/);
});

test('findTests matches a barrel by its folder name, not every index import', () => {
  const tests = [
    { path: 'tests/policy.test.ts', text: "import * as p from '@shared/protocol';" },
    { path: 'shared/agent-lab/x.test.ts', text: "import { a } from './index';" },
    { path: 'src/y.test.ts', text: "import { b } from '../shared/protocol/index.js';" },
  ];
  assert.deepEqual(findTests(['shared/protocol/index.ts'], tests), [
    'src/y.test.ts',
    'tests/policy.test.ts',
  ]);
});

test('changedLines reads new-side ranges from a -U0 diff', () => {
  const diff = '@@ -3,0 +4,2 @@\n+a\n+b\n@@ -10 +12 @@\n-x\n+y\n@@ -20,3 +23,0 @@\n';
  assert.deepEqual(
    [...changedLines(diff)].sort((a, b) => a - b),
    [4, 5, 12]
  );
});

test('markChanged flags survivors on changed lines, and every line of a new file', () => {
  const list = [
    { file: 'shared/a.ts', line: 4 },
    { file: 'shared/a.ts', line: 9 },
    { file: 'shared/new.ts', line: 1 },
  ];
  const marked = markChanged(list, { 'shared/a.ts': new Set([4]), 'shared/new.ts': 'all' });
  assert.deepEqual(
    marked.map((s) => s.onChange),
    [true, false, true]
  );
});

test('findTests resolves relative imports of a barrel from beside and below it', () => {
  const tests = [
    { path: 'shared/collections/postman/import.test.ts', text: "import { a } from './index';" },
    { path: 'shared/agent-lab/__tests__/r.test.ts', text: "import { b } from '../index';" },
    { path: 'shared/agent-lab/__tests__/s.test.ts', text: "import { c } from '..';" },
    { path: 'shared/other/x.test.ts', text: "import { d } from './index';" },
  ];
  assert.deepEqual(findTests(['shared/collections/postman/index.ts'], tests), [
    'shared/collections/postman/import.test.ts',
  ]);
  assert.deepEqual(findTests(['shared/agent-lab/index.ts'], tests), [
    'shared/agent-lab/__tests__/r.test.ts',
    'shared/agent-lab/__tests__/s.test.ts',
  ]);
});

test('findTests resolves relative module imports without matching same-named modules elsewhere', () => {
  const tests = [
    { path: 'shared/protocol/__tests__/a.test.ts', text: "import { x } from '../binary.js';" },
    { path: 'shared/import/b.test.ts', text: "import { x } from './binary';" },
  ];
  assert.deepEqual(findTests(['shared/protocol/binary.ts'], tests), [
    'shared/protocol/__tests__/a.test.ts',
  ]);
});

test('runsInRootConfig keeps root-project tests and drops cli/, extension/ and e2e', () => {
  assert.equal(runsInRootConfig('src/lib/x.test.ts'), true);
  assert.equal(runsInRootConfig('electron/main/__tests__/x.test.ts'), true);
  assert.equal(runsInRootConfig('cli/src/runner/__tests__/x.test.ts'), false);
  assert.equal(runsInRootConfig('extension/vscode/test/unit/x.test.ts'), false);
  assert.equal(runsInRootConfig('e2e/x.spec.ts'), false);
});
