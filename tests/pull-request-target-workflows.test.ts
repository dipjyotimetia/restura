import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// `pull_request_target` runs with repository secrets. Checking out PR code in
// such a run is the "pwn request" pattern (OpenSSF Scorecard
// Dangerous-Workflow, code-scanning alert #318). PR content may come in only
// as git objects that are read with `git diff` / `git show`.
const dir = resolve(process.cwd(), '.github/workflows');
const workflows = readdirSync(dir)
  .filter((name) => name.endsWith('.yml'))
  .map((name) => ({
    name,
    body: readFileSync(resolve(dir, name), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n'),
  }))
  .filter(({ body }) => /^ {2}pull_request_target:/m.test(body));

describe('pull_request_target workflows', () => {
  it('are the known, reviewed set', () => {
    expect(workflows.map(({ name }) => name).sort()).toEqual([
      'claude-code-review.yml',
      'merge-lane.yml',
      'renovate-auto-approve.yml',
    ]);
  });

  for (const { name, body } of workflows) {
    it(`${name} never checks out pull request code`, () => {
      const checkoutRefs = [
        ...body.matchAll(/uses: actions\/checkout@[^\n]*\n(?: {8,}.*\n)*/g),
      ].map(([step]) => step.match(/^\s+ref: (.*)$/m)?.[1]?.trim() ?? '<default>');
      for (const ref of checkoutRefs) {
        expect(ref, `${name} checkout ref`).not.toMatch(
          /pull_request|refs\/pull|head_ref|github\.head/
        );
      }
      expect(body).not.toMatch(/\bgit (checkout|switch|worktree add)\b/);
      expect(body).not.toMatch(/\bgh pr checkout\b/);
    });

    // Anthropic's OIDC exchange rejects pull_request_target runs with "Invalid
    // OIDC token" (anthropics/claude-code-action#713). The job token skips it.
    it(`${name} gives claude-code-action the job token instead of OIDC`, () => {
      const claudeSteps = [
        ...body.matchAll(/uses: anthropics\/claude-code-action@[^\n]*\n(?:(?: {8,}.*)?\n)*/g),
      ].map(([step]) => step);
      expect(claudeSteps).toHaveLength(name === 'claude-code-review.yml' ? 2 : 0);
      for (const step of claudeSteps) {
        expect(step).toMatch(/^ {10}github_token: \$\{\{ github\.token \}\}$/m);
      }
      if (claudeSteps.length > 0) {
        expect(body).not.toMatch(/^\s+id-token: write\b/m);
        expect(body).not.toMatch(/^\s+contents: write\b/m);
      }
    });
  }
});
