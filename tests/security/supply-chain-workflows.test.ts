// Supply-chain invariants for every GitHub Actions workflow (epic #1283).
// zizmor (workflow-lint.yml) covers generic Actions hazards; these pin the
// Restura-specific rules from docs/SUPPLY_CHAIN_HARDENING.md so a workflow edit
// can't quietly undo them.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WORKFLOW_DIR = resolve(process.cwd(), '.github/workflows');
const workflows = readdirSync(WORKFLOW_DIR)
  .filter((f) => f.endsWith('.yml'))
  .map((file) => ({ file, source: readFileSync(join(WORKFLOW_DIR, file), 'utf8') }));

/** Top-level job blocks (`  <id>:` under `jobs:`), keyed by job id. */
function jobsOf(source: string): Array<{ id: string; body: string }> {
  const jobsStart = source.search(/^jobs:\s*$/m);
  if (jobsStart === -1) return [];
  const lines = source.slice(jobsStart).split('\n').slice(1);
  const jobs: Array<{ id: string; lines: string[] }> = [];
  for (const line of lines) {
    const header = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (header?.[1]) jobs.push({ id: header[1], lines: [] });
    else jobs.at(-1)?.lines.push(line);
  }
  return jobs.map((j) => ({ id: j.id, body: j.lines.join('\n') }));
}

/** `run:` command lines that install the repo's (not a pinned CI tool's) deps. */
function repoInstallLines(body: string): string[] {
  return body
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .filter((l) => /\bnpm (ci|install)\b/.test(l))
    .filter((l) => !/--prefix \.github\/tools\//.test(l))
    .filter((l) => !/npm install --global npm@/.test(l))
    .filter((l) => !/--package-lock-only/.test(l));
}

const RELEASE_WORKFLOWS = [
  'release.yml',
  'release-desktop.yml',
  'release-docker.yml',
  'release-web.yml',
  'release-signing-check.yml',
  'extension-vscode-release.yml',
  'extension-chrome-release.yml',
];

describe('supply-chain workflow invariants', () => {
  it('installs repo dependencies with install scripts disabled everywhere', () => {
    const offenders = workflows.flatMap(({ file, source }) =>
      repoInstallLines(source)
        .filter((l) => !l.includes('--ignore-scripts'))
        .map((l) => `${file}: ${l.trim()}`)
    );
    expect(offenders).toEqual([]);
  });

  it('never installs or builds repo dependencies in a job that can mint an OIDC token', () => {
    const offenders: string[] = [];
    for (const { file, source } of workflows) {
      for (const job of jobsOf(source)) {
        if (!/^\s+id-token: write\b/m.test(job.body)) continue;
        if (repoInstallLines(job.body).length > 0) offenders.push(`${file} → ${job.id}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps provenance and npm publishing in their own artifact-only jobs', () => {
    // release.yml calls one workflow per target (desktop, Docker, web) plus the
    // release-feed rebuild. A calling job only grants the ceiling for the called
    // jobs, so the check follows the call: steps that hold `id-token: write`
    // sit in these jobs only.
    const releaseSource = workflows.find((w) => w.file === 'release.yml')?.source ?? '';
    const called = [
      ...releaseSource.matchAll(/^\s+uses: \.\/\.github\/workflows\/([\w.-]+\.yml)\s*$/gm),
    ].map((m) => m[1] as string);
    expect(called.sort()).toEqual([
      'release-desktop.yml',
      'release-docker.yml',
      'release-feed.yml',
      'release-web.yml',
    ]);
    // A called job with no `permissions:` of its own inherits the workflow's
    // block, and without one the calling job's grant (which can hold
    // `id-token: write`). Each called file must set its own read-only block.
    for (const file of called) {
      const source = workflows.find((w) => w.file === file)?.source ?? '';
      expect(source, file).toMatch(/^permissions:\s*\n\s+contents: read\s*$/m);
    }
    const jobs = new Map<string, string>();
    for (const file of ['release.yml', ...called]) {
      const source = workflows.find((w) => w.file === file)?.source;
      expect(source, file).toBeDefined();
      for (const job of jobsOf(source ?? '')) {
        if (/^\s+uses: \.\/\.github\/workflows\//m.test(job.body)) {
          // A calling job runs no steps of its own.
          expect(job.body, `${file} → ${job.id}`).not.toMatch(/^\s+steps:/m);
          continue;
        }
        jobs.set(`${file} → ${job.id}`, job.body);
      }
    }
    const holders = [...jobs]
      .filter(([, body]) => /^\s+id-token: write\b/m.test(body))
      .map(([id]) => id);
    expect(holders.sort()).toEqual([
      'release-desktop.yml → attest-desktop',
      'release-docker.yml → attest-image',
      'release.yml → publish-cli',
    ]);
    for (const id of [
      'release-desktop.yml → attest-desktop',
      'release-docker.yml → attest-image',
    ]) {
      expect(jobs.get(id), id).not.toContain('actions/checkout@');
    }
    expect(jobs.get('release.yml → publish-cli')).toContain('npm publish "$TARBALL"');
    // npm 12 treats a bare `dist-npm/x.tgz` as GitHub shorthand (EALLOWGIT).
    expect(jobs.get('release.yml → publish-cli')).toContain('tarballs=(./dist-npm/*.tgz)');
  });

  it('drops the checkout token unless a job deliberately pushes', () => {
    const offenders: string[] = [];
    for (const { file, source } of workflows) {
      const steps = source.split(/\n(?=\s*- (?:name:|uses:))/);
      for (const step of steps) {
        if (!/uses: actions\/checkout@/.test(step)) continue;
        if (/persist-credentials: false/.test(step)) continue;
        // An explicit `true` must carry a zizmor suppression with a reason.
        if (/persist-credentials: true # zizmor: ignore\[artipacked\] -- \S/.test(step)) continue;
        offenders.push(`${file}: ${step.trim().split('\n')[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('grants no write scope at workflow level', () => {
    const offenders = workflows
      .filter(({ source }) => {
        const block = source.match(/^permissions:\n((?: {2}.*\n)+)/m)?.[1] ?? '';
        return /: write\b/.test(block);
      })
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it('keeps the Cloudflare token out of jobs that build, or install PR code', () => {
    // Build and deploy are separate jobs: the job that holds the account-wide
    // token gets the built output as an artifact and runs no build tooling.
    const offenders: string[] = [];
    for (const { file, source } of workflows) {
      for (const job of jobsOf(source)) {
        if (!job.body.includes('secrets.CLOUDFLARE_API_TOKEN')) continue;
        // A calling job only forwards the secret to a called workflow's jobs.
        if (/^\s+uses: \.\/\.github\/workflows\//m.test(job.body)) continue;
        const code = job.body
          .split('\n')
          .filter((l) => !l.trim().startsWith('#'))
          .join('\n');
        if (/\bnpm (run|exec)\b|\bnpm --prefix \S+ (run|ci)\b/.test(code)) {
          offenders.push(`${file} → ${job.id}`);
        }
        // ci.yml runs on pull requests: never install the PR's lockfile there.
        if (file === 'ci.yml' && repoInstallLines(code).length > 0) {
          offenders.push(`${file} → ${job.id} (npm install)`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('restores no dependency cache in release, signing or extension jobs', () => {
    for (const file of RELEASE_WORKFLOWS) {
      const source = workflows.find((w) => w.file === file)?.source ?? '';
      expect(source, file).not.toMatch(/^\s+cache: ["']?npm["']?\s*$/m);
      expect(source, file).not.toContain('type=gha');
    }
  });

  it('publishes extensions from jobs that install only the pinned publishers', () => {
    for (const file of ['extension-vscode-release.yml', 'extension-chrome-release.yml']) {
      const source = workflows.find((w) => w.file === file)?.source ?? '';
      const publish = jobsOf(source).find((j) => j.id === 'publish');
      expect(publish, file).toBeDefined();
      expect(publish?.body).toContain('environment: extensions');
      expect(publish?.body).toContain('npm ci --prefix .github/tools/publish');
      expect(repoInstallLines(publish?.body ?? '')).toEqual([]);
      expect(publish?.body).not.toMatch(/^\s*run: npx /m);
      // No GitHub release: a `vscode-v*`/`chrome-v*` release would become the
      // newest entry the desktop app's beta-channel updater reads.
      expect(source, file).not.toContain('gh release create');
      expect(publish?.body).not.toContain('contents: write');
    }
  });

  it("makes `cache: ''` disable setup-node's automatic npm cache too", () => {
    // setup-node auto-caches npm whenever package.json has `packageManager`,
    // even with `cache: ''`, unless package-manager-cache is false.
    const action = readFileSync(
      resolve(process.cwd(), '.github/actions/setup-node-npm/action.yml'),
      'utf8'
    );
    expect(action).toContain("package-manager-cache: ${{ inputs.cache != '' }}");
  });

  it('runs no npm-installed code in a job that keeps the checkout token', () => {
    const offenders: string[] = [];
    for (const { file, source } of workflows) {
      for (const job of jobsOf(source)) {
        if (!/persist-credentials: true/.test(job.body)) continue;
        const npmLines = job.body
          .split('\n')
          .filter((l) => !l.trim().startsWith('#'))
          .filter((l) => /\bnpm (ci|install|rebuild|exec)\b|^\s*(run: )?npx /.test(l));
        if (npmLines.length > 0) offenders.push(`${file} → ${job.id}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('attests installers downloaded by exact artifact name, never a pattern', () => {
    const desktop = workflows.find((w) => w.file === 'release-desktop.yml')?.source ?? '';
    const attest = jobsOf(desktop).find((j) => j.id === 'attest-desktop')?.body ?? '';
    expect(attest).not.toMatch(/^\s+pattern:/m);
    expect(attest).not.toContain('merge-multiple');
    for (const os of ['macOS', 'Windows', 'Linux']) {
      expect(attest).toContain(`name: installers-${os}`);
    }
  });

  it('reads release secrets only inside the main-only `release` environment', () => {
    // A job that names a release secret must declare `environment: release`,
    // so the secret is out of reach of a workflow edited on another branch
    // (#1286). Calling jobs (`uses:`) can't declare one; the called job does.
    const offenders: string[] = [];
    for (const file of [
      'release.yml',
      'release-desktop.yml',
      'release-web.yml',
      'release-feed.yml',
      'release-signing-check.yml',
    ]) {
      const source = workflows.find((w) => w.file === file)?.source ?? '';
      for (const job of jobsOf(source)) {
        const body = job.body
          .split('\n')
          .filter((l) => !l.trim().startsWith('#'))
          .join('\n');
        if (/^\s+uses: \.\/\.github\/workflows\//m.test(body)) continue;
        if (!/secrets\.(?!GITHUB_TOKEN\b)[A-Z_]+/.test(body)) continue;
        if (!/^ {4}environment: release\s*$/m.test(body)) offenders.push(`${file} → ${job.id}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps `release`-only secrets out of workflows that run outside that environment', () => {
    // These live only in the main-only `release` environment once #1286's
    // settings are applied, so any other workflow that reads them breaks when
    // the repository copies are deleted. RELEASE_PR_APP_*, CLOUDFLARE_ACCOUNT_ID
    // and WORKER_PROXY_TOKEN stay repository secrets (docs/CI_CD.md §6), because
    // the merge bots, PR previews and the docs deploy read them. A read is fine
    // as the fallback of a repository secret (`secrets.X || secrets.<this>`).
    const releaseOnly = [
      'CLOUDFLARE_API_TOKEN',
      'CSC_LINK',
      'CSC_KEY_PASSWORD',
      'WIN_CSC_LINK',
      'WIN_CSC_KEY_PASSWORD',
      'APPLE_ID',
      'APPLE_APP_SPECIFIC_PASSWORD',
      'APPLE_TEAM_ID',
      'SENTRY_DSN',
      'SENTRY_AUTH_TOKEN',
      'SENTRY_ORG',
      'SENTRY_PROJECT',
    ];
    const releaseFlow = new Set([
      'release.yml',
      'release-desktop.yml',
      'release-web.yml',
      'release-feed.yml',
      'release-signing-check.yml',
    ]);
    const read = new RegExp(`(\\|\\|\\s*)?secrets\\.(${releaseOnly.join('|')})\\b`, 'g');
    const offenders: string[] = [];
    for (const { file, source } of workflows) {
      if (releaseFlow.has(file)) continue;
      source.split('\n').forEach((line, i) => {
        if (line.trim().startsWith('#')) return;
        for (const m of line.matchAll(read)) {
          if (!m[1]) offenders.push(`${file}:${i + 1} → ${m[2]}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('publishes a stable release from a dispatch on main, never from a pull_request event', () => {
    const release = workflows.find((w) => w.file === 'release.yml')?.source ?? '';
    expect(release).not.toMatch(/^ {2}pull_request(_target)?:/m);
    expect(release).not.toContain('github.event.pull_request');
    const jobs = new Map(jobsOf(release).map((j) => [j.id, j.body]));
    const dispatch = jobs.get('dispatch-publish') ?? '';
    expect(dispatch).toContain('actions: write');
    expect(dispatch).toContain('inputs[release_pr]=');
    expect(dispatch).not.toContain('actions/checkout@');
    expect(dispatch).not.toContain('secrets.');
    expect(dispatch).not.toMatch(/\bnpm (ci|install|run|rebuild|exec)\b/);
    expect(jobs.get('release-pr')).not.toContain('secrets.');
  });

  it('keeps release secrets out of the job that runs `npm run validate`', () => {
    const release = workflows.find((w) => w.file === 'release.yml')?.source ?? '';
    const jobs = new Map(jobsOf(release).map((j) => [j.id, j.body]));
    expect(jobs.get('preflight')).toContain('npm run validate');
    expect(jobs.get('preflight')).not.toContain('secrets.');
    const secretsJob = (jobs.get('release-secrets') ?? '')
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(secretsJob).toContain('secrets.CSC_LINK');
    expect(secretsJob).not.toContain('actions/checkout@');
    expect(secretsJob).not.toMatch(/\bnpm (ci|install|run|rebuild|exec)\b/);
  });

  it('gives every release job below an opt-in job its own `if:`', () => {
    // A job with no `if:` gets success(), which also skips when ANY ancestor
    // was skipped. publish-docker is opt-in, so a job that only inherits that
    // default is silently skipped on every normal release (the release-notes
    // feed was skipped from v1.21.0 to v1.23.1 this way).
    const source = workflows.find((w) => w.file === 'release.yml')?.source ?? '';
    const jobs = new Map(jobsOf(source).map((j) => [j.id, j.body]));
    const needsOf = (body: string): string[] => {
      const m =
        body.match(/^ {4}needs:\s*\[([^\]]*)\]/m) ?? body.match(/^ {4}needs:\s*([\w-]+)\s*$/m);
      if (!m?.[1]) return [];
      return m[1]
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
    };
    const below = (id: string, target: string, seen = new Set<string>()): boolean => {
      if (seen.has(id)) return false;
      seen.add(id);
      return needsOf(jobs.get(id) ?? '').some((n) => n === target || below(n, target, seen));
    };
    expect(jobs.has('publish-docker')).toBe(true);
    const offenders = [...jobs]
      .filter(([id]) => below(id, 'publish-docker'))
      .filter(([, body]) => !/^ {4}if:/m.test(body))
      .map(([id]) => id);
    expect(offenders).toEqual([]);
  });
});
