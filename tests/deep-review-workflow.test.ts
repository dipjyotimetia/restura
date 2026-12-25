import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
}
const source = read('.github/workflows/deep-review.yml');
const workflow = load(source) as {
  on: Record<string, unknown>;
  jobs: Record<string, { if: string; permissions: Record<string, string>; steps: Step[] }>;
};
const job = workflow.jobs['deep-review'];

describe('Deep Review workflow', () => {
  it("runs only for the owner's own branches", () => {
    expect(Object.keys(workflow.on)).toEqual(['pull_request']);
    expect(job?.if).toContain('github.event.pull_request.user.login == github.repository_owner');
    expect(job?.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(job?.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
  });

  it('checks out the default branch and a pinned deep-review, never the pull request', () => {
    const checkouts = (job?.steps ?? []).filter((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkouts).toHaveLength(2);
    expect(checkouts[0]?.with?.ref).toBe('${{ github.event.repository.default_branch }}');
    expect(checkouts[1]?.with?.repository).toBe('dipjyotimetia/deep-review');
    expect(checkouts[1]?.with?.ref).toMatch(/^[0-9a-f]{40}$/);
  });

  it('gives the Claude token to the review step only', () => {
    const holders = (job?.steps ?? []).filter((s) => JSON.stringify(s).includes('secrets.'));
    expect(holders.map((s) => s.name)).toEqual(['Review']);
    expect(source.match(/\bsecrets\.\w+/g)).toEqual(['secrets.CLAUDE_CODE_OAUTH_TOKEN']);
  });

  it('skips every path that REVIEW.md skips', () => {
    const section = read('REVIEW.md').split('## Paths to skip')[1]?.split('\n## ')[0] ?? '';
    const list = section.split('\n').find((line) => line.startsWith('`package-lock.json`')) ?? '';
    const skipped = [...list.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
    expect(skipped.length).toBeGreaterThan(5);
    const config = load(read('.github/ai-review.yml')) as { paths: { exclude: string[] } };
    const missing = skipped.filter(
      (path) => !config.paths.exclude.some((glob) => glob === path || glob === `**/${path}`)
    );
    expect(missing).toEqual([]);
  });
});
