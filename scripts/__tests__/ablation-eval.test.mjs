import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyPruneRule,
  auditTranscript,
  blindDiff,
  buildTrialScore,
  findLeaks,
  judgeScore,
  median,
  nonDiscriminating,
  parseJudgeJson,
  reviewTrialScore,
} from '../ablation-eval.mjs';

test('median handles odd, even and empty sets', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([null, undefined]), null);
});

test('the prune rule keeps a larger arm only when it wins by the threshold', () => {
  assert.deepEqual(applyPruneRule({ C: 6, B: 7.9, A: 7.99 }, ['C', 'B', 'A'], 2).winner, 'C');
  const stepwise = applyPruneRule({ C: 4, B: 6, A: 7.9 }, ['C', 'B', 'A'], 2);
  assert.equal(stepwise.winner, 'B');
  assert.deepEqual(
    stepwise.steps.map((s) => [s.arm, s.against, s.kept]),
    [
      ['B', 'C', true],
      ['A', 'B', false],
    ]
  );
  assert.equal(applyPruneRule({ C: 4, B: null, A: 6 }, ['C', 'B', 'A'], 2).winner, 'A');
});

test('cost is reported per step and decides only when the prereg sets maxCostRatio', () => {
  const medians = { C: 4, B: 7 };
  const costs = { C: 0.2, B: 0.5 };
  const reported = applyPruneRule(medians, ['C', 'B'], 2, { costs });
  assert.equal(reported.winner, 'B');
  assert.equal(reported.steps[0].costRatio, 2.5);
  const capped = applyPruneRule(medians, ['C', 'B'], 2, { costs, maxCostRatio: 1.5 });
  assert.equal(capped.winner, 'C');
  assert.deepEqual(
    capped.steps.map((s) => [s.keptOnScore, s.kept]),
    [[true, false]]
  );
  // Missing cost never blocks a score win.
  assert.equal(applyPruneRule(medians, ['C', 'B'], 2, { maxCostRatio: 1.5 }).winner, 'B');
});

test('a family whose arms tie on the median is flagged as non-discriminating', () => {
  assert.equal(nonDiscriminating({ A: 4, B: 4, C: 4 }), true);
  assert.equal(nonDiscriminating({ A: 4, B: 4.5, C: 4 }), false);
  assert.equal(nonDiscriminating({ A: 4, B: null }), false);
});

test('blindDiff removes index lines, commit ids and temp paths', () => {
  const out = blindDiff(
    `diff --git a/x.ts b/x.ts\nindex abc1234..def5678 100644\n--- a/x.ts\n+++ b/x.ts\n+// ${'a'.repeat(40)} restura-build-eval-task-AbC12\n`
  );
  assert.doesNotMatch(out, /^index /m);
  assert.doesNotMatch(out, /a{40}|restura-build-eval/);
  assert.match(out, /^\+\+\+ b\/x\.ts$/m);
});

const line = (o) => JSON.stringify(o);
const use = (name, input) =>
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });

test('auditTranscript reports what was opened, not what was merely loaded', () => {
  const audit = auditTranscript(
    [
      line({ type: 'system', subtype: 'init', cwd: '/tmp/x/repo', model: 'm', skills: ['tdd'] }),
      use('Read', { file_path: '/tmp/x/repo/docs/agents/architecture.md' }),
      use('Read', { file_path: '/tmp/x/repo/src/a.ts' }),
      use('Read', { file_path: '/etc/hosts.md' }),
      use('Skill', { skill: 'tdd' }),
      use('Task', { subagent_type: 'restura-parity-checker' }),
      use('Bash', { command: 'cat REVIEW.md docs/adr/0001-x.md | head' }),
    ].join('\n')
  );
  assert.deepEqual(audit.openedText, [
    '.agents/skills/tdd/SKILL.md',
    '.claude/agents/restura-parity-checker.md',
    'REVIEW.md',
    'docs/agents/architecture.md',
  ]);
  assert.deepEqual(audit.openedOtherDocs, ['docs/adr/0001-x.md']);
  assert.deepEqual(audit.initSkills, ['tdd']);
  const leaks = findLeaks(audit, new Set(['REVIEW.md', 'docs/agents/architecture.md']));
  assert.deepEqual(leaks.notInArm, [
    '.agents/skills/tdd/SKILL.md',
    '.claude/agents/restura-parity-checker.md',
  ]);
});

test('trial scores follow the pre-registered formula', () => {
  const ok = { status: 'ok', failToPassFraction: 1, passToPassBroken: false };
  assert.equal(buildTrialScore(ok, { judge: 1, probe: true }), 10);
  assert.equal(
    buildTrialScore({ ...ok, failToPassFraction: 0.5 }, { judge: 0.5, probe: false }),
    5
  );
  assert.equal(buildTrialScore({ ...ok, incomplete: true }, { judge: 1, probe: true }), 0);
  assert.equal(buildTrialScore({ status: 'error' }, {}), null);
  assert.equal(reviewTrialScore({ caught: true }, { caught: true }), 10);
  assert.equal(reviewTrialScore({ caught: false }, { caught: true }), 4);
  assert.equal(reviewTrialScore({ caught: true }, { caught: false }), 6);
  assert.equal(reviewTrialScore({ status: 'error' }, { caught: true }), null);
});

test('judge output is parsed strictly and weighted 3/4 surfaces, 1/8 tests, 1/8 scope', () => {
  const v = parseJudgeJson(
    'ok {"web_stream":1,"runner":1,"shared_core":1,"cli":0,"tests":1,"scope":0,"notes":"x"}'
  );
  assert.equal(judgeScore(v), 0.75 * 0.75 + 0.125);
  assert.equal(parseJudgeJson('{"web_stream":1}'), null);
  assert.equal(parseJudgeJson('no json'), null);
});
