// AGENTS.md is the single instruction file for every agent. CLAUDE.md only imports
// it, so the two cannot drift: there is nothing in CLAUDE.md to keep in step.
import { readFileSync, statSync } from 'node:fs';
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
});
