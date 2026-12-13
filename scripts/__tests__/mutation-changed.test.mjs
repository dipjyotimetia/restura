import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findTests,
  formatSurvivors,
  isMutable,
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

test('formatSurvivors writes one file:line repair line per survivor', () => {
  const md = formatSurvivors(survivors(report, '/repo'), 50);
  assert.match(md, /mutation score 50%/);
  assert.match(md, /`shared\/a\.ts:9:3` EqualityOperator: `a <= b`/);
  assert.match(md, /no test reaches this line/);
});

test('vitestConfigSource narrows the root config to the given tests in Node', () => {
  const src = vitestConfigSource(['shared/a.test.ts']);
  assert.match(src, /include: \["shared\/a\.test\.ts"\]/);
  assert.match(src, /environment: 'node'/);
  assert.match(src, /projects: _projects/);
});
