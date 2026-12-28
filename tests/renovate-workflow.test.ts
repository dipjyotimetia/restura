import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Guards the Renovate setup documented in docs/CI_CD.md §4. The cooldown and the
// auto-merge scope live in the shared preset and are not checked here.
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const stripComments = (text: string) =>
  text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');

describe('Renovate config', () => {
  // Comment lines mention forbidden settings by name; match on the config only.
  const config = stripComments(read('.github/renovate.json5'));

  it('replaces Dependabot version updates rather than running alongside them', () => {
    expect(existsSync(resolve(process.cwd(), '.github/dependabot.yml'))).toBe(false);
  });

  it('takes its strategy from the shared preset', () => {
    expect(config).toContain("extends: ['github>dipjyotimetia/repo-index']");
    // The cooldown, the schedule and what auto-merges are decided in the preset.
    expect(config).not.toMatch(
      /minimumReleaseAge|internalChecksFilter|schedule:|vulnerabilityAlerts/
    );
    expect(config).not.toMatch(/automerge: true/);
  });

  it('lets the merge lane, not Renovate, land and update PRs', () => {
    expect(config).toMatch(/platformAutomerge: true/);
    expect(config).toMatch(/rebaseWhen: 'conflicted'/);
    expect(config).not.toMatch(/automergeType: 'branch'/);
  });

  it('never mixes majors with updates that merge by themselves', () => {
    const rules = config.split(/\n {4}\{\n/).slice(1);
    const grouped = rules.filter((rule) => /groupName:/.test(rule));
    expect(grouped.length).toBeGreaterThan(0);
    for (const rule of grouped) {
      const types = rule.match(/matchUpdateTypes: \[([^\]]*)\]/)?.[1] ?? '';
      expect(types).not.toBe('');
      if (types.includes("'major'")) expect(types).toBe("'major'");
    }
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
