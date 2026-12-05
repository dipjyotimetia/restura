// AGENTS.md is the single instruction file for every agent. CLAUDE.md only imports
// it, so the two cannot drift: there is nothing in CLAUDE.md to keep in step.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');

describe('agent instruction files', () => {
  it('CLAUDE.md is only an import of AGENTS.md', () => {
    expect(read('CLAUDE.md').trim()).toBe('@AGENTS.md');
  });

  // Always-loaded text is paid for on every turn of every session. Raising this cap
  // needs an eval run that shows the extra text earns it (ADR-0033).
  it('AGENTS.md stays within its always-loaded budget', () => {
    expect(statSync(join(process.cwd(), 'AGENTS.md')).size).toBeLessThanOrEqual(2200);
  });

  // Folder-scoped instructions load only when an agent works in that folder. Each
  // keeps the root's shape (CLAUDE.md imports AGENTS.md) and stays a short list of
  // scoped commands and gotchas, not a second architecture doc.
  const nested = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '*/AGENTS.md'],
    {
      encoding: 'utf8',
    }
  )
    .split('\n')
    .filter((f) => f && !f.startsWith('.agents/') && !f.includes('node_modules/'));

  it('the main folders have scoped instructions', () => {
    for (const dir of ['src', 'shared', 'worker', 'electron', 'cli', 'extension', 'docs-site']) {
      expect(nested, dir).toContain(`${dir}/AGENTS.md`);
    }
  });

  it.each(nested)('%s has a CLAUDE.md that only imports it and stays short', (file) => {
    const claude = file.replace(/AGENTS\.md$/, 'CLAUDE.md');
    expect(existsSync(join(process.cwd(), claude)), claude).toBe(true);
    expect(read(claude).trim()).toBe('@AGENTS.md');
    expect(statSync(join(process.cwd(), file)).size).toBeLessThanOrEqual(1000);
  });

  it('the codebase map names every tracked top-level folder', () => {
    const map = read('docs/agents/codebase-map.md');
    const dirs = new Set(
      execFileSync('git', ['ls-files'], { encoding: 'utf8' })
        .split('\n')
        .filter((f) => f.includes('/'))
        .map((f) => f.split('/')[0])
    );
    // Tool config folders with no code of their own.
    for (const skip of ['.github', '.husky', '.codex']) dirs.delete(skip);
    for (const dir of dirs) expect(map, dir).toContain(`\`${dir}/\``);
  });
});
