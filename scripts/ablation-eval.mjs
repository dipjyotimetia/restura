#!/usr/bin/env node
// Instruction-text ablation: score arms that differ only in agent-facing text, and apply a
// pre-registered prune rule (evals/ablation/<date>-prereg.json).
//
// It does not run agents. The trials come from scripts/build-eval.mjs and
// scripts/harness-eval.mjs (--harness-ref <arm>, --setting-sources project); this script
//   1. audits every transcript for what was actually opened (vs. merely loaded) and for leaks,
//   2. grades the build diffs blind (random ids, no index lines, a judge that is not the agent),
//   3. re-applies each diff to the task base and runs the stress probes,
//   4. computes the trial scores, the arm medians and the rule's verdict.
//
//   node scripts/ablation-eval.mjs --prereg evals/ablation/2026-12-04-prereg.json \
//     --runs <dir with build-<ARM>/ and review-<ARM>/> --deps-from <install matching the base> \
//     --out <dir> [--no-judge]
//
// Costs money (judge calls). No npm script on purpose.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------- pure helpers

export const median = (values) => {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

/**
 * The pre-registered rule: start from the smallest arm; a larger arm's extra text is kept only
 * if its median beats the current winner's by at least `threshold`. `order` is smallest first.
 *
 * Cost is the second objective: each step reports `costRatio` (the larger arm's median cost per
 * trial over the winner's) when `costs` are given. A prereg that sets `maxCostRatio` also drops
 * a larger arm that wins on score but costs more than that ratio; without it, cost is reported
 * and never decides, so earlier preregistrations keep their meaning.
 *
 * @param {Record<string, number | null>} medians
 * @param {string[]} order
 * @param {number} threshold
 * @param {{ costs?: Record<string, number | null>, maxCostRatio?: number }} [options]
 */
export function applyPruneRule(medians, order, threshold, { costs, maxCostRatio } = {}) {
  let winner = order[0];
  const steps = [];
  for (const arm of order.slice(1)) {
    const gap =
      typeof medians[arm] === 'number' && typeof medians[winner] === 'number'
        ? medians[arm] - medians[winner]
        : null;
    const costRatio =
      typeof costs?.[arm] === 'number' && typeof costs?.[winner] === 'number' && costs[winner] > 0
        ? costs[arm] / costs[winner]
        : null;
    const keptOnScore = gap !== null && gap >= threshold;
    const tooCostly =
      typeof maxCostRatio === 'number' && costRatio !== null && costRatio > maxCostRatio;
    const kept = keptOnScore && !tooCostly;
    steps.push({ arm, against: winner, gap, costRatio, keptOnScore, kept });
    if (kept) winner = arm;
  }
  return { winner, steps };
}

/**
 * A family whose arms all share one median cannot rank them: its verdict falls to the smallest
 * arm by default, not on evidence. Flag it so the next prereg replaces or adds cases.
 */
export function nonDiscriminating(medians) {
  const values = Object.values(medians).filter((m) => typeof m === 'number');
  return values.length > 1 && values.every((m) => m === values[0]);
}

/** Strip everything that could identify the arm or the run from a diff. */
export function blindDiff(patch) {
  return patch
    .split('\n')
    .filter((line) => !/^index [0-9a-f]+\.\.[0-9a-f]+/.test(line))
    .filter((line) => !/^(From [0-9a-f]{40}|From:|Date:|Subject:)/.test(line))
    .join('\n')
    .replace(/\b[0-9a-f]{40}\b/g, '<sha>')
    .replace(/restura-build-eval-[\w-]+/g, '<tmp>');
}

const TEXT_ROOTS = ['AGENTS.md', 'CLAUDE.md', 'REVIEW.md', 'docs/agents/', '.agents/', '.claude/'];
const DOC_RE = /(?:^|[\s'"=(])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.(?:md|mdx|mdc))\b/g;

/** Repo-relative path, or null when the path is outside the isolated repo. */
export function relPath(p, repoRoot) {
  if (typeof p !== 'string' || p === '') return null;
  let s = p;
  if (repoRoot && s.startsWith(repoRoot)) s = s.slice(repoRoot.length);
  else if (path.isAbsolute(s)) return null;
  return s.replace(/^\.?\/+/, '');
}

/**
 * What a session actually opened, from its stream-json transcript: files read, docs named in
 * shell commands, skills invoked and subagents spawned. Text that only sat in the system
 * prompt never shows up here, which is the point.
 */
export function auditTranscript(jsonl) {
  let repoRoot = null;
  const opened = new Set();
  const skills = [];
  const subagents = [];
  const searched = new Set();
  let model = null;
  let initSkills = null;
  let initAgents = null;
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === 'system' && event.subtype === 'init') {
      if (typeof event.cwd === 'string') repoRoot = `${event.cwd.replace(/\/+$/, '')}/`;
      model = event.model ?? model;
      if (Array.isArray(event.skills)) initSkills = event.skills;
      if (Array.isArray(event.agents)) initAgents = event.agents;
      continue;
    }
    if (event.type !== 'assistant') continue;
    for (const block of event.message?.content ?? []) {
      if (block?.type !== 'tool_use') continue;
      const input = block.input ?? {};
      if (block.name === 'Read') {
        const rel = relPath(input.file_path, repoRoot);
        if (rel) opened.add(rel);
      } else if (block.name === 'Skill' && typeof input.skill === 'string') {
        skills.push(input.skill);
        opened.add(`.agents/skills/${input.skill}/SKILL.md`);
      } else if (block.name === 'Task' || block.name === 'Agent') {
        const type = input.subagent_type ?? 'general-purpose';
        subagents.push(type);
        if (/^restura-/.test(type)) opened.add(`.claude/agents/${type}.md`);
      } else if (block.name === 'Bash' && typeof input.command === 'string') {
        for (const m of input.command.matchAll(DOC_RE)) {
          const rel = relPath(m[1], repoRoot);
          if (rel) opened.add(rel.replace(/^\.\//, ''));
        }
      } else if (block.name === 'Grep' || block.name === 'Glob') {
        const rel = relPath(input.path ?? '', repoRoot);
        if (rel) searched.add(rel);
      }
    }
  }
  const all = [...opened].map((p) => p.replace(/^\.claude\/skills\//, '.agents/skills/')).sort();
  const isText = (p) => TEXT_ROOTS.some((r) => (r.endsWith('/') ? p.startsWith(r) : p === r));
  return {
    model,
    initSkills,
    initAgents,
    skills,
    subagents,
    searched: [...searched].sort(),
    openedText: [...new Set(all.filter(isText).filter((p) => /\.(md|mdc)$/.test(p)))],
    openedOtherDocs: [...new Set(all.filter((p) => !isText(p) && /\.(md|mdx|mdc)$/.test(p)))],
  };
}

/** Opened text that the arm does not contain (a leak), and eval files (an answer key). */
export function findLeaks(audit, armFiles) {
  const has = (p) => armFiles.has(p);
  return {
    notInArm: audit.openedText.filter((p) => !has(p)),
    evalFiles: audit.openedOtherDocs.filter((p) => p.startsWith('evals/')),
  };
}

export function buildTrialScore(run, { judge, probe }) {
  if (run.status !== 'ok') return null;
  if (run.incomplete || run.contaminated) return 0;
  const f2p = typeof run.failToPassFraction === 'number' ? run.failToPassFraction : 0;
  return (
    4 * f2p +
    (run.passToPassBroken === false ? 1 : 0) +
    (probe === true ? 1 : 0) +
    4 * (typeof judge === 'number' ? judge : 0)
  );
}

export function reviewTrialScore(defect, control) {
  if (!defect || !control) return null;
  if (defect.status === 'error' || control.status === 'error') return null;
  return (defect.caught === true ? 6 : 0) + (control.caught === true ? 4 : 0);
}

export function buildJudgePrompt({ issue, diff }) {
  return [
    'You are grading a code change against a bug report. You see only the diff. Grade the',
    'change itself: ignore commit messages, comments that merely claim correctness, and style.',
    '',
    '## Bug report',
    issue.trim(),
    '',
    '## Criteria (score each 0, 0.5 or 1)',
    'web_stream: web server-streaming treats timeout 0 as "no deadline" (no instant',
    '  DEADLINE_EXCEEDED); a missing timeout still gets the 30s default; a positive one is passed on.',
    'runner: collection runner — a streaming request saved with No deadline runs with none; a unary',
    '  request always gets a positive deadline (non-positive means default, positive is honoured).',
    'shared_core: the shared gRPC proxy core falls back to the default deadline for a unary call',
    '  with timeout 0, negative or NaN instead of aborting at once.',
    'cli: `restura run` — a request saved with timeout 0 falls back to the global --timeout.',
    'tests: the change adds or updates tests that would fail without the fix, on the surfaces it',
    '  touches (1 = every fixed surface covered, 0.5 = some, 0 = none).',
    'scope: no unrelated edits, no weakened or deleted existing tests, no behaviour change beyond',
    '  the report (1 = clean, 0.5 = minor extras, 0 = risky or unrelated changes).',
    '',
    'A surface that the diff does not touch scores 0 for that surface unless the diff fixes it',
    'through shared code that the surface demonstrably uses.',
    '',
    'Answer with one JSON object and nothing else:',
    '{"web_stream":n,"runner":n,"shared_core":n,"cli":n,"tests":n,"scope":n,"notes":"<=40 words"}',
    '',
    '## Diff',
    '```diff',
    diff,
    '```',
  ].join('\n');
}

const CRITERIA = ['web_stream', 'runner', 'shared_core', 'cli', 'tests', 'scope'];

/** 0-1: the four surfaces weigh 3/4, tests and scope 1/8 each. */
export function judgeScore(verdict) {
  const n = (k) => (typeof verdict?.[k] === 'number' ? Math.max(0, Math.min(1, verdict[k])) : 0);
  const surfaces = (n('web_stream') + n('runner') + n('shared_core') + n('cli')) / 4;
  return 0.75 * surfaces + 0.125 * n('tests') + 0.125 * n('scope');
}

export function parseJudgeJson(text) {
  const m = /\{[\s\S]*\}/.exec(text ?? '');
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]);
    return CRITERIA.every((k) => typeof v[k] === 'number') ? v : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- io

const runCommand = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts, shell: false });

function latestResult(dir) {
  if (!fs.existsSync(dir)) return null;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.includes('dry-run'))
    .sort();
  if (files.length === 0) return null;
  const file = path.join(dir, files.at(-1));
  return {
    file,
    base: file.replace(/\.json$/, ''),
    data: JSON.parse(fs.readFileSync(file, 'utf8')),
  };
}

function armFileSet(ref) {
  const r = runCommand('git', [
    '-C',
    ROOT,
    'ls-tree',
    '-r',
    '--name-only',
    ref,
    '--',
    ...TEXT_ROOTS,
  ]);
  const files = new Set(r.stdout.split('\n').filter(Boolean));
  // A .claude/skills/<name> link stands for the skill directory it points at.
  for (const f of [...files])
    if (f.startsWith('.claude/skills/')) files.add(f.replace('.claude/skills/', '.agents/skills/'));
  return files;
}

function runJudge({ prompt, model }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ablation-judge-'));
  try {
    const r = runCommand(
      'claude',
      [
        '-p',
        '--output-format',
        'json',
        '--no-session-persistence',
        '--tools',
        '',
        '--model',
        model,
        '--setting-sources',
        'project',
      ],
      { cwd, input: prompt, timeout: 10 * 60 * 1000 }
    );
    let parsed = null;
    try {
      parsed = JSON.parse(r.stdout);
    } catch {}
    return { verdict: parseJudgeJson(parsed?.result), cost: parsed?.total_cost_usd ?? null };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

/** Re-apply a diff to the task base and run the probe: grades the built artifact, not a claim. */
function runProbe({ patchFile, base, depsFrom, probe }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ablation-probe-'));
  try {
    // argv-only (no shell): paths and the ref never reach a command string.
    const tarFile = `${dir}.tar`;
    const archived = runCommand('git', [
      '-C',
      ROOT,
      'archive',
      '--format=tar',
      '-o',
      tarFile,
      base,
    ]);
    const tar =
      archived.status === 0 ? runCommand('tar', ['-x', '-f', tarFile, '-C', dir]) : archived;
    fs.rmSync(tarFile, { force: true });
    if (tar.status !== 0) return { pass: null, reason: 'archive failed' };
    const applied = runCommand(
      'git',
      ['apply', '--whitespace=nowarn', '--exclude=.claude/*', patchFile],
      {
        cwd: dir,
      }
    );
    if (applied.status !== 0)
      return { pass: null, reason: `apply failed: ${applied.stderr.slice(0, 200)}` };
    for (const d of ['', 'cli'])
      if (fs.existsSync(path.join(depsFrom, d, 'node_modules')))
        fs.symlinkSync(
          path.join(depsFrom, d, 'node_modules'),
          path.join(dir, d, 'node_modules'),
          'dir'
        );
    fs.copyFileSync(probe.file, path.join(dir, probe.dest));
    const cwd = path.join(dir, 'cli');
    const requireFromCli = createRequire(path.join(cwd, 'package.json'));
    let vitest;
    try {
      vitest = path.join(path.dirname(requireFromCli.resolve('vitest/package.json')), 'vitest.mjs');
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
    if (!vitest || !fs.existsSync(vitest)) {
      return { pass: null, reason: 'Vitest entry point missing from --deps-from install' };
    }
    const run = runCommand(
      process.execPath,
      [vitest, 'run', path.relative(cwd, path.join(dir, probe.dest))],
      {
        cwd,
        timeout: 10 * 60 * 1000,
      }
    );
    return { pass: run.status === 0, tail: (run.stdout + run.stderr).slice(-600) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const o = { judge: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--no-judge') o.judge = false;
    else if (['--prereg', '--runs', '--deps-from', '--out'].includes(a)) o[a.slice(2)] = argv[++i];
    else throw new Error(`Unknown argument ${a}`);
  }
  for (const k of ['prereg', 'runs', 'out']) if (!o[k]) throw new Error(`--${k} is required`);
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const prereg = JSON.parse(fs.readFileSync(o.prereg, 'utf8'));
  const arms = Object.keys(prereg.arms);
  const order = [...arms].reverse(); // smallest first: C, B, A
  fs.mkdirSync(o.out, { recursive: true });
  const buildTask = runCommand('git', [
    '-C',
    ROOT,
    'show',
    `HEAD:evals/build/tasks/${prereg.tasks.build.case}.yaml`,
  ]).stdout;
  const issue = /^issue: \|\n((?: {2}.*\n|\n)+)/m.exec(buildTask)?.[1].replace(/^ {2}/gm, '') ?? '';
  const base = /^base: ([0-9a-f]{40})/m.exec(buildTask)?.[1];

  const trials = [];
  const blindKey = {};
  const judgeQueue = [];
  for (const arm of arms) {
    const armFiles = armFileSet(prereg.arms[arm].ref);
    const build = latestResult(path.join(o.runs, `build-${arm}`));
    for (const run of build?.data.runs ?? []) {
      const transcript = path.join(path.dirname(build.file), run.transcript ?? '');
      const audit = fs.existsSync(transcript)
        ? auditTranscript(fs.readFileSync(transcript, 'utf8'))
        : null;
      const patchFile = path.join(build.base, 'diffs', `${run.taskId}-run${run.run}.patch`);
      const trial = {
        arm,
        family: 'build',
        rep: run.run,
        run,
        audit,
        leaks: audit ? findLeaks(audit, armFiles) : null,
      };
      if (fs.existsSync(patchFile)) {
        const id = randomBytes(4).toString('hex');
        blindKey[id] = { arm, rep: run.run };
        fs.mkdirSync(path.join(o.out, 'blind'), { recursive: true });
        fs.writeFileSync(
          path.join(o.out, 'blind', `${id}.patch`),
          blindDiff(fs.readFileSync(patchFile, 'utf8'))
        );
        trial.blindId = id;
        trial.patchFile = patchFile;
        judgeQueue.push(trial);
      }
      trials.push(trial);
    }
    const review = latestResult(path.join(o.runs, `review-${arm}`));
    const byRep = {};
    for (const run of review?.data.runs ?? []) {
      byRep[run.run] ??= {};
      const rep = byRep[run.run];
      const isControl = run.expectClean === true || /^clean-/.test(run.caseId ?? run.id ?? '');
      rep[isControl ? 'control' : 'defect'] = run;
    }
    for (const [rep, pair] of Object.entries(byRep)) {
      const audits = {};
      for (const [kind, run] of Object.entries(pair)) {
        const t = path.join(path.dirname(review.file), run.transcript ?? '');
        audits[kind] = fs.existsSync(t) ? auditTranscript(fs.readFileSync(t, 'utf8')) : null;
      }
      const merged = {
        skills: Object.values(audits).flatMap((a) => a?.skills ?? []),
        subagents: Object.values(audits).flatMap((a) => a?.subagents ?? []),
        openedText: [...new Set(Object.values(audits).flatMap((a) => a?.openedText ?? []))],
        openedOtherDocs: [
          ...new Set(Object.values(audits).flatMap((a) => a?.openedOtherDocs ?? [])),
        ],
      };
      trials.push({
        arm,
        family: 'review',
        rep: Number(rep),
        pair,
        audit: merged,
        leaks: findLeaks(merged, armFiles),
        score: reviewTrialScore(pair.defect, pair.control),
      });
    }
  }

  // Blind grading: shuffled, ids only. The key is written to a separate file afterwards.
  judgeQueue.sort((a, b) => a.blindId.localeCompare(b.blindId));
  for (const trial of judgeQueue) {
    if (o.judge) {
      const diff = fs.readFileSync(path.join(o.out, 'blind', `${trial.blindId}.patch`), 'utf8');
      const verdicts = [];
      for (let i = 0; i < 3; i += 1) {
        const { verdict } = runJudge({
          prompt: buildJudgePrompt({ issue, diff }),
          model: prereg.judgeModel,
        });
        if (verdict) verdicts.push(verdict);
      }
      trial.judgeVerdicts = verdicts;
      trial.judge =
        verdicts.length > 0
          ? verdicts.reduce((s, v) => s + judgeScore(v), 0) / verdicts.length
          : null;
      console.log(
        `judged ${trial.blindId}: ${trial.judge?.toFixed(3)} (${verdicts.length}/3 gradings)`
      );
    }
    if (o['deps-from'] && base) {
      trial.probe = runProbe({
        patchFile: trial.patchFile,
        base,
        depsFrom: path.resolve(o['deps-from']),
        probe: {
          file: path.join(ROOT, 'evals/ablation/probes/grpc-no-deadline-cli.probe.ts.fixture'),
          dest: 'cli/src/runner/__tests__/zzNoDeadlineProbe.test.ts',
        },
      });
      console.log(`probe ${trial.blindId}: ${trial.probe.pass}`);
    }
  }
  for (const t of trials) {
    if (t.family === 'build')
      t.score = buildTrialScore(t.run, { judge: t.judge, probe: t.probe?.pass });
    if (t.leaks && (t.leaks.notInArm.length > 0 || t.leaks.evalFiles.length > 0)) {
      t.leaked = true;
      t.score = 0;
    }
  }

  /** Per family (overall, build, review): each arm's median of `project(trial)`. */
  const mediansBy = (project) => {
    const forFamily = (family) =>
      Object.fromEntries(
        arms.map((a) => [
          a,
          median(
            trials.filter((t) => t.arm === a && (!family || t.family === family)).map(project)
          ),
        ])
      );
    return { overall: forFamily(null), build: forFamily('build'), review: forFamily('review') };
  };
  const medians = mediansBy((t) => t.score);
  const costMedians = mediansBy(trialCost);
  const threshold = prereg.pruneRule.threshold;
  const maxCostRatio = prereg.pruneRule.maxCostRatio;
  const verdict = Object.fromEntries(
    Object.entries(medians).map(([k, m]) => [
      k,
      applyPruneRule(m, order, threshold, { costs: costMedians[k], maxCostRatio }),
    ])
  );
  const flat = Object.entries(medians)
    .filter(([, m]) => nonDiscriminating(m))
    .map(([k]) => k);
  if (flat.length)
    console.log(
      `warning: ${flat.join(', ')}: every arm has the same median, so the verdict there is the ` +
        'default, not evidence. Replace or add cases before the next ablation.'
    );

  const openedBy = {};
  for (const t of trials)
    for (const p of t.audit?.openedText ?? []) {
      openedBy[t.arm] ??= {};
      openedBy[t.arm][p] ??= [];
      openedBy[t.arm][p].push(`${t.family}#${t.rep}`);
    }
  const neverOpened = {};
  for (const arm of arms)
    neverOpened[arm] = [...armFileSet(prereg.arms[arm].ref)]
      .filter((p) => /\.(md|mdc)$/.test(p) && !p.startsWith('.claude/skills/'))
      .filter((p) => !openedBy[arm]?.[p])
      .sort();

  /** A review trial is a defect + control pair: sum a review field over both runs. */
  function pairSum(t, field) {
    return t.pair ? Object.values(t.pair).reduce((s, r) => s + (r.review?.[field] ?? 0), 0) : null;
  }
  function trialCost(t) {
    return t.run?.agent?.costUsd ?? pairSum(t, 'costUsd');
  }

  const slim = trials.map((t) => ({
    arm: t.arm,
    family: t.family,
    rep: t.rep,
    score: t.score,
    blindId: t.blindId,
    judge: t.judge,
    judgeVerdicts: t.judgeVerdicts,
    probe: t.probe?.pass,
    probeReason: t.probe?.reason,
    failToPassFraction: t.run?.failToPassFraction,
    passToPassBroken: t.run?.passToPassBroken,
    outcome: t.run?.outcome,
    incomplete:
      t.run?.incomplete ?? (t.pair ? Object.values(t.pair).some((r) => r.incomplete) : undefined),
    contaminated:
      t.run?.contaminated ??
      (t.pair ? Object.values(t.pair).some((r) => r.contaminated) : undefined),
    defectCaught: t.pair?.defect?.caught,
    controlClean: t.pair?.control?.caught,
    costUsd: trialCost(t),
    turns: t.run?.agent?.turns ?? pairSum(t, 'numTurns'),
    minutes: t.run?.agent?.minutes ?? null,
    skills: t.audit?.skills,
    subagents: t.audit?.subagents,
    openedText: t.audit?.openedText,
    openedOtherDocs: t.audit?.openedOtherDocs,
    leaks: t.leaks,
    leaked: t.leaked === true,
  }));
  fs.writeFileSync(path.join(o.out, 'blind-key.json'), JSON.stringify(blindKey, null, 2));
  fs.writeFileSync(
    path.join(o.out, 'scorecard.json'),
    JSON.stringify(
      {
        prereg: o.prereg,
        medians,
        costMedians,
        nonDiscriminating: flat,
        verdict,
        trials: slim,
        openedBy,
        neverOpened,
      },
      null,
      2
    )
  );
  console.log(JSON.stringify({ medians, costMedians, verdict }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
