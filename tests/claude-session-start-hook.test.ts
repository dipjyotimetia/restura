// The SessionStart hook tells Claude when the toolchain or dependencies are
// missing, because the formatter/lint hooks otherwise no-op silently.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const HOOK = resolve(process.cwd(), '.claude/hooks/session-start.mjs');

function sandbox(): { temp: string; hooksDir: string } {
  const temp = mkdtempSync(join(tmpdir(), 'restura-session-start-'));
  const hooksDir = join(temp, '.claude', 'hooks');
  mkdirSync(hooksDir, { recursive: true });
  for (const h of ['_shared.mjs', 'session-start.mjs']) {
    cpSync(resolve(process.cwd(), '.claude/hooks', h), join(hooksDir, h));
  }
  return { temp, hooksDir };
}

function run(hooksDir: string, temp: string, source = 'startup') {
  return spawnSync('node', [join(hooksDir, 'session-start.mjs')], {
    cwd: temp,
    env: { ...process.env, CLAUDE_PROJECT_DIR: temp },
    input: JSON.stringify({ session_id: 's', hook_event_name: 'SessionStart', source }),
    encoding: 'utf8',
  });
}

describe('session-start hook (pure helpers)', async () => {
  const mod = await import(HOOK);

  it('versionMatches treats a major-only .nvmrc as a range and exact pins as exact', () => {
    expect(mod.versionMatches('24', '24.18.0')).toBe(true);
    expect(mod.versionMatches('24.18.0', '24.18.0')).toBe(true);
    expect(mod.versionMatches('24.18.0', '24.17.0')).toBe(false);
    expect(mod.versionMatches('24', '22.22.0')).toBe(false);
    expect(mod.versionMatches(null, '22.0.0')).toBe(true); // unknown wanted: no nag
  });

  it('toolchainNotes is silent when everything matches', () => {
    expect(
      mod.toolchainNotes({
        nvmrc: '24.18.0',
        nodeVersion: '24.18.0',
        npmEngine: '12.1.0',
        npmVersion: '12.1.0',
        hasBiome: true,
        hasVitest: true,
        linkedWorktree: false,
      })
    ).toEqual([]);
  });

  it('toolchainNotes names each problem and the matching fix', () => {
    const notes: string[] = mod.toolchainNotes({
      nvmrc: '24.18.0',
      nodeVersion: '22.22.0',
      npmEngine: '12.1.0',
      npmVersion: '10.9.4',
      hasBiome: false,
      hasVitest: false,
      linkedWorktree: true,
    });
    expect(notes).toHaveLength(3);
    expect(notes[0]).toMatch(/Node 24\.18\.0 is required .* runs Node 22\.22\.0/);
    expect(notes[1]).toContain('npm install -g npm@12.1.0');
    expect(notes[2]).toContain('biome, vitest');
    expect(notes[2]).toContain('npm run worktree:setup');
    expect(
      mod.toolchainNotes({
        nvmrc: '24.18.0',
        nodeVersion: '24.18.0',
        npmEngine: null,
        npmVersion: null,
        hasBiome: false,
        hasVitest: true,
        linkedWorktree: false,
      })[0]
    ).toContain('`npm ci`');
  });
});

describe('session-start hook (compaction context)', async () => {
  const mod = await import(HOOK);
  const clean = { files: [], verified: true, judgeFiles: [], judged: true };

  it('re-injects the task notes verbatim and points at the file', () => {
    const out = mod.compactionContext({
      notes: 'Spec: #42\nOwned: shared/protocol/',
      status: clean,
    });
    expect(out).toContain('restura-task-notes.md');
    expect(out).toContain('    Spec: #42');
    expect(out).toContain('    Owned: shared/protocol/');
    expect(out).not.toContain('Verify:');
  });

  it('asks for notes to be written when there are none', () => {
    expect(mod.compactionContext({ notes: null, status: clean })).toContain(
      'No task notes on disk'
    );
  });

  it('caps oversized notes', () => {
    const out = mod.compactionContext({
      notes: 'x'.repeat(mod.TASK_NOTES_MAX + 500),
      status: clean,
    });
    expect(out).toContain('truncated');
    expect(out.length).toBeLessThan(mod.TASK_NOTES_MAX + 1000);
  });

  it('names the branch, its commits and the issues they cite', () => {
    const out = mod.compactionContext({
      notes: null,
      status: clean,
      branch: { branch: 'fix/x', total: 1, commits: ['abc123 fix: y (#42)'], issues: ['#42'] },
    });
    expect(out).toContain('Branch `fix/x`, 1 commit(s) since main: abc123 fix: y (#42)');
    expect(out).toContain('Issues cited in those commits: #42');
  });

  it('says when only the latest 10 commits are shown, and when the base is unknown', () => {
    const many = mod.compactionContext({
      notes: null,
      status: clean,
      branch: { branch: 'b', total: 30, commits: ['a x'], issues: [] },
    });
    expect(many).toContain('30 commit(s) since main, latest 10: a x');
    const none = mod.compactionContext({
      notes: null,
      status: clean,
      branch: { branch: 'b', total: null, commits: [], issues: [] },
    });
    expect(none).toContain('no merge-base with main found');
  });

  it('labels the notes as agent-written data', () => {
    expect(mod.compactionContext({ notes: 'x', status: clean })).toContain('Agent-written data');
  });

  it('reports stale verify and missing judge state', () => {
    const out = mod.compactionContext({
      notes: null,
      status: {
        files: ['a.ts'],
        verified: false,
        judgeFiles: ['shared/protocol/x.ts'],
        judged: false,
      },
    });
    expect(out).toContain('NOT verified');
    expect(out).toContain('no passing verdict');
  });
});

describe('session-start hook (process)', () => {
  it('after a compaction, re-injects task notes from the git dir', () => {
    const { temp, hooksDir } = sandbox();
    writeFileSync(join(temp, '.nvmrc'), `${process.versions.node}\n`);
    writeFileSync(join(temp, 'package.json'), '{"name":"x"}');
    mkdirSync(join(temp, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(temp, 'node_modules', '.bin', 'biome'), '');
    writeFileSync(join(temp, 'node_modules', '.bin', 'vitest'), '');
    spawnSync('git', ['init', '-q'], { cwd: temp });
    writeFileSync(join(temp, '.git', 'restura-task-notes.md'), 'Constraint: keep CLI parity\n');
    const startup = run(hooksDir, temp);
    expect(startup.stdout).toBe(''); // a normal start stays silent
    const res = run(hooksDir, temp, 'compact');
    expect(res.status).toBe(0);
    const ctx = JSON.parse(res.stdout).hookSpecificOutput.additionalContext;
    expect(ctx).toContain('Restored after context compaction');
    expect(ctx).toContain('Constraint: keep CLI parity');
  });

  it('emits additionalContext when dependencies are missing and never fails', () => {
    const { temp, hooksDir } = sandbox();
    writeFileSync(join(temp, '.nvmrc'), `${process.versions.node}\n`);
    writeFileSync(join(temp, 'package.json'), '{"name":"x"}');
    const res = run(hooksDir, temp);
    expect(res.status).toBe(0);
    expect(res.stderr).toBe('');
    const out = JSON.parse(res.stdout);
    expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(out.hookSpecificOutput.additionalContext).toContain('Dependencies are not installed');
    expect(out.hookSpecificOutput.additionalContext).not.toContain('Node ');
  });

  it('stays silent when the toolchain and dependencies are present', () => {
    const { temp, hooksDir } = sandbox();
    writeFileSync(join(temp, '.nvmrc'), `${process.versions.node}\n`);
    writeFileSync(join(temp, 'package.json'), '{"name":"x"}');
    mkdirSync(join(temp, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(temp, 'node_modules', '.bin', 'biome'), '');
    writeFileSync(join(temp, 'node_modules', '.bin', 'vitest'), '');
    const res = run(hooksDir, temp);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('');
  });

  it('survives malformed stdin', () => {
    const { temp, hooksDir } = sandbox();
    const res = spawnSync('node', [join(hooksDir, 'session-start.mjs')], {
      cwd: temp,
      env: { ...process.env, CLAUDE_PROJECT_DIR: temp },
      input: 'not json',
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
  });
});
