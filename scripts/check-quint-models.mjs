#!/usr/bin/env node
// Check the Quint learning models in docs/learning/models.
//
// For every model this typechecks the spec, runs its `quint test` scenarios,
// and model-checks every invariant exhaustively with `quint verify --backend
// tlc` (Quint compiles the spec to TLA+ through Apalache and runs TLC on it).
// The safe configurations must hold and reach exactly the pinned number of
// distinct states, so a change that silently shrinks the state space fails.
// The broken configurations are negative controls: each must produce a
// counterexample for its named invariant, not a parse or type error, while
// their `TypeOK` still holds.
//
// Quint comes from the lockfile-pinned folder .github/tools/quint
// (`npm ci --prefix .github/tools/quint --ignore-scripts`), or from QUINT_BIN.
// Java 17+ must be on PATH. Quint runs Apalache, which this script downloads
// itself from the pinned release and checks against APALACHE.sha256 before
// unpacking it under QUINT_HOME (default ~/.quint), where Quint looks for it.
//
// Usage: node scripts/check-quint-models.mjs
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MODELS_DIR = join(REPO_ROOT, 'docs', 'learning', 'models');

export const APALACHE = {
  version: '0.62.4',
  url: 'https://github.com/apalache-mc/apalache/releases/download/v0.62.4/apalache.tgz',
  // From the release's sha256sum.txt.
  sha256: '8ac8488422c30d552735bae11b92a2d014d8e02e8608702acc08f9a2d8a9abb2',
};

/**
 * Each model file, the instance modules that hold its `quint test` runs, the
 * safe configurations with the distinct-state count TLC reached on the
 * original TLA+ models, and the broken configurations with the invariant
 * each one must violate and the invariants that must still hold there.
 */
export const MODELS = [
  {
    file: 'HttpSend.qnt',
    tests: ['HttpSendSafe'],
    safe: [
      {
        main: 'HttpSendSafe',
        invariants: ['TypeOK', 'SlotOwnership', 'HistoryRespectsAbort', 'NoStaleView'],
        distinctStates: 55986,
      },
    ],
    broken: [],
  },
  {
    file: 'StreamSession.qnt',
    tests: ['StreamSessionSafe', 'StreamSessionBroken'],
    safe: [
      {
        main: 'StreamSessionSafe',
        invariants: ['TypeOK', 'NoStale', 'CurrentVisible'],
        distinctStates: 43,
      },
    ],
    broken: [{ main: 'StreamSessionBroken', violates: 'NoStale', holds: ['TypeOK'] }],
  },
  {
    file: 'AgentRun.qnt',
    tests: ['AgentRunSafe'],
    safe: [{ main: 'AgentRunSafe', invariants: ['TypeOK', 'Safe'], distinctStates: 12 }],
    broken: [],
  },
  {
    file: 'CollectionSync.qnt',
    tests: ['CollectionSyncSafe', 'CollectionSyncBroken'],
    safe: [
      {
        main: 'CollectionSyncSafe',
        invariants: ['TypeOK', 'NoStaleWrite', 'AckOnlyApplied'],
        distinctStates: 682,
      },
    ],
    broken: [{ main: 'CollectionSyncBroken', violates: 'NoStaleWrite', holds: ['TypeOK'] }],
  },
];

/**
 * Reads TLC's summary line from `quint verify --backend tlc` output.
 * @param {string} output
 * @returns {{ generated: number, distinct: number } | undefined}
 */
export function parseTlcStats(output) {
  const match = /([\d,]+) states generated, ([\d,]+) distinct states found/.exec(output);
  if (!match) return undefined;
  const toInt = (/** @type {string} */ s) => Number(s.replaceAll(',', ''));
  return { generated: toInt(match[1]), distinct: toInt(match[2]) };
}

/**
 * Classifies a `quint verify` run: `holds`, `violated` (a counterexample) or
 * `error` (anything else, such as a parse, type or tool failure).
 * @param {number | null} status
 * @param {string} output
 * @returns {'holds' | 'violated' | 'error'}
 */
export function verifyOutcome(status, output) {
  if (status === 0 && /\[ok\] No violation found/.test(output)) return 'holds';
  if (status !== 0 && /found a counterexample/.test(output)) return 'violated';
  return 'error';
}

function quintBin() {
  if (process.env.QUINT_BIN) return process.env.QUINT_BIN;
  const pinned = join(REPO_ROOT, '.github', 'tools', 'quint', 'node_modules', '.bin', 'quint');
  if (existsSync(pinned)) return pinned;
  throw new Error(
    'Quint is not installed. Run: npm ci --prefix .github/tools/quint --ignore-scripts (or set QUINT_BIN).'
  );
}

function quintHome() {
  return process.env.QUINT_HOME ?? join(homedir(), '.quint');
}

async function ensureApalache() {
  const dist = join(quintHome(), `apalache-dist-${APALACHE.version}`);
  if (existsSync(join(dist, 'apalache', 'bin', 'apalache-mc'))) return;
  console.log(`Downloading Apalache ${APALACHE.version}...`);
  const res = await fetch(APALACHE.url);
  if (!res.ok) throw new Error(`Apalache download failed: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== APALACHE.sha256) {
    throw new Error(`Apalache checksum mismatch: expected ${APALACHE.sha256}, got ${digest}`);
  }
  mkdirSync(dist, { recursive: true });
  const archive = join(mkdtempSync(join(tmpdir(), 'apalache-')), 'apalache.tgz');
  writeFileSync(archive, bytes);
  const untar = spawnSync('tar', ['-xzf', archive, '-C', dist], { stdio: 'inherit' });
  rmSync(dirname(archive), { recursive: true, force: true });
  if (untar.status !== 0) throw new Error('Unpacking Apalache failed');
}

/**
 * @param {string[]} args
 * @param {string} cwd
 */
function quint(args, cwd) {
  const run = spawnSync(quintBin(), args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, QUINT_HOME: quintHome() },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

/**
 * A free local TCP port. Each `quint verify` starts its own Apalache server
 * on it, so this run never collides with another one on Apalache's default
 * port 8822 (two worktrees, or a hand-run `quint verify`).
 * @returns {Promise<number>}
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('No free port'))));
    });
  });
}

/**
 * Exhaustive TLC check of `invariants` (all must hold) on one instance module.
 * @param {string} file
 * @param {string} main
 * @param {string[]} invariants
 * @param {string} cwd
 */
async function verify(file, main, invariants, cwd) {
  const port = await freePort();
  return quint(
    [
      'verify',
      file,
      '--main',
      main,
      '--backend',
      'tlc',
      '--apalache-version',
      APALACHE.version,
      '--server-endpoint',
      `localhost:${port}`,
      '--invariants',
      ...invariants,
    ],
    cwd
  );
}

async function main() {
  const java = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (java.error || java.status !== 0) throw new Error('Java 17 or later must be on PATH.');
  await ensureApalache();

  // quint verify writes _apalache-out into its working directory.
  const work = mkdtempSync(join(tmpdir(), 'quint-models-'));
  /** @type {string[]} */
  const failures = [];
  /**
   * @param {string} label
   * @param {boolean} ok
   * @param {string} detail
   * @param {string} [output]
   */
  const report = (label, ok, detail, output) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${detail}`);
    if (!ok) {
      failures.push(label);
      if (output) console.log(output.trimEnd().split('\n').slice(-40).join('\n'));
    }
  };

  try {
    for (const model of MODELS) {
      const file = join(MODELS_DIR, model.file);

      const typecheck = quint(['typecheck', file], work);
      report(
        `${model.file} typecheck`,
        typecheck.status === 0,
        'types and effects',
        typecheck.output
      );

      for (const main of model.tests) {
        // The TypeScript evaluator needs no second download; the runs are tiny.
        const test = quint(['test', file, '--main', main, '--backend', 'typescript'], work);
        const passing = /(\d+) passing/.exec(test.output)?.[1] ?? '0';
        report(`${main} test`, test.status === 0, `${passing} passing`, test.output);
      }

      for (const config of model.safe) {
        const run = await verify(file, config.main, config.invariants, work);
        const outcome = verifyOutcome(run.status, run.output);
        const stats = parseTlcStats(run.output);
        const ok = outcome === 'holds' && stats?.distinct === config.distinctStates;
        report(
          `${config.main} verify`,
          ok,
          `${config.invariants.join(', ')} ${outcome}; ${stats?.distinct ?? '?'} distinct states (expected ${config.distinctStates})`,
          run.output
        );
      }

      for (const config of model.broken) {
        const run = await verify(file, config.main, [config.violates], work);
        const outcome = verifyOutcome(run.status, run.output);
        report(
          `${config.main} negative control`,
          outcome === 'violated',
          `${config.violates} ${outcome === 'violated' ? 'violated, as intended' : outcome}`,
          run.output
        );
        const rest = await verify(file, config.main, config.holds, work);
        const restOutcome = verifyOutcome(rest.status, rest.output);
        report(
          `${config.main} verify`,
          restOutcome === 'holds',
          `${config.holds.join(', ')} ${restOutcome}`,
          rest.output
        );
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} Quint check(s) failed: ${failures.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log('\nAll Quint model checks passed.');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
