import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Guards the Renovate supply-chain invariants documented in docs/CI_CD.md §4.
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const stripComments = (text: string, marker: string) =>
  text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith(marker))
    .join('\n');

describe('Renovate config', () => {
  // Comment lines mention forbidden settings by name; match on the config only.
  const config = stripComments(read('.github/renovate.json5'), '//');

  it('replaces Dependabot version updates rather than running alongside them', () => {
    expect(existsSync(resolve(process.cwd(), '.github/dependabot.yml'))).toBe(false);
  });

  it('auto-merges through PRs, never by pushing to main', () => {
    expect(config).toMatch(/automergeType: 'pr'/);
    expect(config).not.toMatch(/automergeType: 'branch'/);
  });

  it('keeps the release-age cooldown and lets vulnerability fixes bypass it', () => {
    expect(config).toMatch(/^ {2}minimumReleaseAge: '7 days',$/m);
    expect(config).toMatch(/internalChecksFilter: 'strict'/);
    expect(config).toMatch(/minimumReleaseAgeBehaviour: 'timestamp-required'/);
    const vuln = config.slice(
      config.indexOf('vulnerabilityAlerts: {'),
      config.indexOf('packageRules:')
    );
    expect(vuln).toMatch(/minimumReleaseAge: null/);
  });

  it('never auto-merges updates that skip the cooldown', () => {
    const vuln = config.slice(
      config.indexOf('vulnerabilityAlerts: {'),
      config.indexOf('packageRules:')
    );
    expect(vuln).toMatch(/automerge: false/);
  });

  it('never auto-merges majors or same-version digest changes', () => {
    const rules = config.split(/\n {4}\{\n/).slice(1);
    for (const rule of rules) {
      if (/automerge: true/.test(rule)) {
        expect(rule).toMatch(/matchUpdateTypes: \[[^\]]*\]/);
        expect(rule).not.toMatch(/matchUpdateTypes: \[[^\]]*'major'/);
        // A same-version digest change is what a repointed (possibly poisoned) tag looks like.
        expect(rule).not.toMatch(/matchUpdateTypes: \[[^\]]*'digest'/);
      }
      // A group name shared by auto-merged and manual updates would mix them in one PR.
      if (/groupName:/.test(rule)) {
        expect(rule).toMatch(/matchUpdateTypes: \[[^\]]*\]/);
      }
    }
  });
});

describe('Renovate auto-approve workflow', () => {
  const body = stripComments(read('.github/workflows/renovate-auto-approve.yml'), '#');

  it('runs main’s copy of the file and never checks out or merges PR code', () => {
    expect(body).toMatch(/^ {2}pull_request_target:/m);
    expect(body).not.toMatch(/^on:\s*\n\s+pull_request:/m);
    expect(body).not.toContain('actions/checkout');
    expect(body).not.toMatch(/\bnpm\b/);
    expect(body).not.toContain('gh pr merge');
    expect(body).not.toContain('--admin');
  });

  it('approves only PRs Renovate authored and queued for auto-merge itself', () => {
    const condition = body.match(/^ {4}if: (.*)$/m)?.[1] ?? '';
    // A bare `${{ }}` expression: text around it would make the condition always true.
    expect(condition).toMatch(/^\$\{\{ .* \}\}( #.*)?$/);
    expect(condition).toContain("github.actor == 'renovate[bot]'");
    expect(condition).toContain("github.event.pull_request.user.login == 'renovate[bot]'");
    expect(condition).toContain(
      "github.event.pull_request.auto_merge.enabled_by.login == 'renovate[bot]'"
    );
    expect(condition).toContain(
      'github.event.pull_request.head.repo.full_name == github.repository'
    );
  });

  it('checks the committer, not just the spoofable author', () => {
    expect(body).toContain(String.raw`renovate\[bot\] (web-flow|renovate\[bot\]) valid$`);
  });

  it('pins the approval to the head SHA it verified', () => {
    expect(body).toContain('[ "$last" = "$HEAD_SHA" ]');
    expect(body).toContain('commit_id="$HEAD_SHA"');
    expect(body).not.toContain('gh pr review');
  });

  it('scopes the App token to approving', () => {
    expect(body).toContain('permission-pull-requests: write');
    expect(body).not.toMatch(/permission-contents:/);
  });
});

describe('Secret-bearing PR jobs', () => {
  it('Claude skill review skips bot-authored PRs (Renovate PRs receive secrets)', () => {
    const review = read('.github/workflows/claude-code-review.yml');
    const job = review.slice(review.indexOf('  claude-skill-review:'));
    expect(job.slice(0, job.indexOf('    concurrency:'))).toContain(
      "github.event.pull_request.user.type != 'Bot'"
    );
  });

  it('CI deploy preview skips Renovate and Dependabot PRs by PR author', () => {
    const ci = read('.github/workflows/ci.yml');
    // build-preview gates the preview; deploy-preview only runs after it.
    const start = ci.indexOf('  build-preview:');
    const job = ci.slice(start, ci.indexOf('    runs-on:', start));
    expect(job).toContain("github.event.pull_request.user.login != 'renovate[bot]'");
    expect(job).toContain("github.event.pull_request.user.login != 'dependabot[bot]'");
    const deploy = ci.slice(ci.indexOf('  deploy-preview:'));
    expect(deploy.match(/^ {4}needs: \[([^\]]+)\]/m)?.[1]).toBe('build-preview');
  });
});
