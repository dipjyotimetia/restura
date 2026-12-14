import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  DEFAULT_JUDGE_KEYWORDS,
  DEFAULT_JUDGE_PATHS,
  needsJudge,
  parseJudgeKeywords,
  parseJudgePaths,
} from '../../.claude/hooks/_shared.mjs';
import {
  failureExcerpt,
  judgeVerdict,
  parseReviewReport,
  pinProblem,
  planSteps,
  reviewReusable,
} from '../verify-changed.mjs';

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
    'suppression ratchet',
    'type-check:related',
    'vitest related (tests importing changed sources)',
    'architecture:check',
  ]);
  const related = plan.steps[3];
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

const header = (i, depth = 'deep', round = 1) =>
  `# Review — ${i + 2} findings (${i} Important, 2 Nit, 0 Pre-existing) · depth ${depth} · round ${round}\n\n## Correctness\n`;

test('parses the code-review report header', () => {
  assert.deepEqual(parseReviewReport(`preamble\n${header(1, 'standard', 2)}`), {
    total: 3,
    important: 1,
    nit: 2,
    preExisting: 0,
    depth: 'standard',
    round: 2,
  });
  assert.equal(parseReviewReport('LGTM, ship it'), null);
});

test('judge verdict: 0 Important passes, any Important fails, round 3 says stop', () => {
  assert.equal(judgeVerdict(parseReviewReport(header(0)), { judgeRequired: true }).verdict, 'pass');
  const fail = judgeVerdict(parseReviewReport(header(2, 'deep', 3)), { judgeRequired: true });
  assert.equal(fail.verdict, 'fail');
  assert.match(fail.reason, /--round 4/);
  assert.match(fail.reason, /stop and ask/);
});

test('judge verdict: not a report, or a Quick review of a high-risk path, is invalid', () => {
  assert.equal(judgeVerdict(null, { judgeRequired: true }).verdict, 'invalid');
  assert.equal(
    judgeVerdict(parseReviewReport(header(0, 'quick')), { judgeRequired: true }).verdict,
    'invalid'
  );
  assert.equal(
    judgeVerdict(parseReviewReport(header(0, 'quick')), { judgeRequired: false }).verdict,
    'pass'
  );
});

test('judge paths come from REVIEW.md "Review depth" and match by prefix, file or basename', () => {
  const md = [
    '## Rounds',
    '`not/this/`',
    '## Review depth',
    'The `code-review` skill picks a depth. Deep paths:',
    '',
    '`shared/protocol/`, `worker/` (auth, `dns-guard-node.ts`), `skills-lock.json`, any `allowScripts` change.',
    '',
    '## Rounds',
    '`also/not/`',
  ].join('\n');
  const paths = parseJudgePaths(md);
  assert.deepEqual(paths, ['shared/protocol/', 'worker/', 'dns-guard-node.ts', 'skills-lock.json']);
  assert.ok(needsJudge('shared/protocol/sse.ts', paths));
  assert.ok(needsJudge('skills-lock.json', paths));
  assert.ok(needsJudge('electron/main/net/dns-guard-node.ts', paths));
  assert.equal(needsJudge('src/a.ts', paths), false);
  assert.equal(needsJudge('not/this/x.ts', paths), false);
  assert.equal(parseJudgePaths('# no such section'), null);
});

test('the built-in judge list and keywords match REVIEW.md "Review depth"', () => {
  const md = readFileSync(new URL('../../REVIEW.md', import.meta.url), 'utf8');
  assert.deepEqual(parseJudgePaths(md), DEFAULT_JUDGE_PATHS);
  assert.deepEqual(parseJudgeKeywords(md), DEFAULT_JUDGE_KEYWORDS);
});

test('a recorded verdict must come from a run pinned to the current content', () => {
  const pin = { signature: 'abc', startedAt: 1000 };
  assert.match(pinProblem(undefined, 'abc', 2000), /--start-judge/);
  assert.match(pinProblem(pin, 'changed', 2000), /changed after the judge started/);
  assert.match(pinProblem(pin, 'abc', 500), /predates/);
  assert.equal(pinProblem(pin, 'abc', 2000), null);
});

test('ship-check reuses a judge report only for a passing whole-branch verdict on the same content', () => {
  const judge = (over) => ({
    judge: {
      verdict: 'pass',
      signature: 'j',
      branchSignature: 'b',
      reportSha256: 'r',
      round: 1,
      ...over,
    },
  });
  assert.equal(reviewReusable(judge({}), 'b', 'r'), true);
  assert.equal(reviewReusable(judge({ round: undefined }), 'b', 'r'), true);
  assert.equal(reviewReusable(judge({}), 'edited', 'r'), false);
  assert.equal(reviewReusable(judge({ verdict: 'fail' }), 'b', 'r'), false);
  // A round >= 2 report reviewed only the delta.
  assert.equal(reviewReusable(judge({ round: 2 }), 'b', 'r'), false);
  // The report file was replaced (or is missing) after recording.
  assert.equal(reviewReusable(judge({}), 'b', 'other'), false);
  assert.equal(reviewReusable(judge({}), 'b', null), false);
  // The pin saw a dirty tree, or files changed between pin and record.
  assert.equal(reviewReusable(judge({ branchSignature: null }), null, 'r'), false);
  assert.equal(reviewReusable(judge({ branchSignature: undefined }), undefined, 'r'), false);
  assert.equal(reviewReusable(null, 'b', 'r'), false);
});

test('lint tolerates files biome ignores; agent docs run their budget test', () => {
  const plan = planSteps(['.claude/hooks/x.mjs', 'AGENTS.md', 'cli/AGENTS.md'], () => true);
  const lint = plan.steps.find((s) => s.name.startsWith('lint'));
  assert.ok(lint.command.includes('--no-errors-on-unmatched'));
  assert.ok(plan.steps.some((s) => s.name === 'agent docs budget and parity'));
});

test('editing the judge itself is flagged as editing the checks', () => {
  const plan = planSteps(['.agents/skills/code-review/references/briefs.md'], () => true);
  assert.deepEqual(plan.selfModifying, ['.agents/skills/code-review/references/briefs.md']);
});
