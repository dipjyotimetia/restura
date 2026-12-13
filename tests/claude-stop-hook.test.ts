import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Claude Stop hook', () => {
  it('emits valid Stop hook JSON when reminders are present', () => {
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'src'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    writeFileSync(join(temp, 'src', 'changed.ts'), 'export const changed = true;\n');

    execFileSync('git', ['init'], { cwd: temp, stdio: 'ignore' });
    execFileSync('git', ['add', 'src/changed.ts'], { cwd: temp, stdio: 'ignore' });

    const output = execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
      cwd: temp,
      env: { ...process.env, CLAUDE_PROJECT_DIR: temp },
      input: JSON.stringify({
        session_id: 'test',
        transcript_path: join(temp, 'transcript.jsonl'),
        hook_event_name: 'Stop',
        stop_hook_active: false,
      }),
      encoding: 'utf8',
    });

    const parsed = JSON.parse(output) as { decision?: string; reason?: string };
    expect(parsed.decision).toBe('block');
    expect(parsed.reason).toContain('run the `verify` skill');
  });

  it('gives the docs-site reminder once per branch, not once per new feature file', () => {
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-docs-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'src', 'features', 'x'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    execFileSync('git', ['init', '-b', 'feat/docs-once'], { cwd: temp, stdio: 'ignore' });

    const stop = () => {
      const out = execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
        cwd: temp,
        env: { ...process.env, CLAUDE_PROJECT_DIR: temp },
        input: JSON.stringify({ session_id: 'test-docs', stop_hook_active: false }),
        encoding: 'utf8',
      });
      return out ? ((JSON.parse(out) as { reason?: string }).reason ?? '') : '';
    };

    writeFileSync(join(temp, 'src', 'features', 'x', 'a.ts'), 'export const a = 1;\n');
    execFileSync('git', ['add', '-A'], { cwd: temp, stdio: 'ignore' });
    expect(stop()).toContain('docs-site reminder');

    writeFileSync(join(temp, 'src', 'features', 'x', 'b.ts'), 'export const b = 1;\n');
    execFileSync('git', ['add', '-A'], { cwd: temp, stdio: 'ignore' });
    expect(stop()).not.toContain('docs-site reminder');
  });

  it('reminds to launch the desktop app when electron paths changed', () => {
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-desktop-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'electron', 'main'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    writeFileSync(join(temp, 'electron', 'main', 'main.ts'), 'export {}\n');

    execFileSync('git', ['init'], { cwd: temp, stdio: 'ignore' });
    execFileSync('git', ['add', 'electron/main/main.ts'], { cwd: temp, stdio: 'ignore' });

    const output = execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
      cwd: temp,
      env: { ...process.env, CLAUDE_PROJECT_DIR: temp },
      input: JSON.stringify({
        session_id: 'test-desktop',
        transcript_path: join(temp, 'transcript.jsonl'),
        hook_event_name: 'Stop',
        stop_hook_active: false,
      }),
      encoding: 'utf8',
    });

    const parsed = JSON.parse(output) as { decision?: string; reason?: string };
    expect(parsed.decision).toBe('block');
    expect(parsed.reason).toContain('electron:smoke:unpacked');
    expect(parsed.reason).toContain('electron:smoke:unpacked');
  });

  it('does not block again when stop_hook_active is true, and logs it as reentrant', () => {
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-active-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'src'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    writeFileSync(join(temp, 'src', 'changed.ts'), 'export const changed = true;\n');
    execFileSync('git', ['init'], { cwd: temp, stdio: 'ignore' });
    execFileSync('git', ['add', 'src/changed.ts'], { cwd: temp, stdio: 'ignore' });

    const output = execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
      cwd: temp,
      env: { ...process.env, CLAUDE_PROJECT_DIR: temp },
      input: JSON.stringify({
        session_id: 'loop',
        hook_event_name: 'Stop',
        stop_hook_active: true,
      }),
      encoding: 'utf8',
    });

    expect(output).toBe('');
    const cols = readFileSync(join(temp, '.claude', 'metrics', 'stop-outcomes.log'), 'utf8')
      .trimEnd()
      .split('\t');
    expect(cols.slice(1)).toEqual(['loop', '-', 'reentrant']);
  });

  it("a throwing check never swallows another check's reminder", () => {
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-throw-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'src'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    writeFileSync(join(temp, 'src', 'changed.ts'), 'export const changed = true;\n');
    execFileSync('git', ['init'], { cwd: temp, stdio: 'ignore' });
    execFileSync('git', ['add', 'src/changed.ts'], { cwd: temp, stdio: 'ignore' });

    const run = (throwIn = '') =>
      execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
        cwd: temp,
        env: { ...process.env, CLAUDE_PROJECT_DIR: temp, RESTURA_STOP_CHECKS_TEST_THROW: throwIn },
        input: JSON.stringify({ session_id: 's', hook_event_name: 'Stop' }),
        encoding: 'utf8',
      });
    const reason = (out: string) => (out ? (JSON.parse(out) as { reason: string }).reason : '');

    // verify runs (and, before the fix, wrote its marker) before lint throws.
    expect(reason(run('lint'))).toContain('run the `verify` skill');
    // The emitted reminder is deduped on the next stop.
    expect(run()).toBe('');

    // A throw in an EARLIER check must not lose a later reminder either.
    writeFileSync(join(temp, 'src', 'other.ts'), 'export const other = 1;\n');
    execFileSync('git', ['add', 'src/other.ts'], { cwd: temp, stdio: 'ignore' });
    expect(reason(run('docs-site'))).toContain('run the `verify` skill');
  });

  it('a reminder whose emission is lost is not marked as seen', () => {
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-mark-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'src'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    writeFileSync(join(temp, 'src', 'changed.ts'), 'export const changed = true;\n');
    execFileSync('git', ['init'], { cwd: temp, stdio: 'ignore' });
    execFileSync('git', ['add', 'src/changed.ts'], { cwd: temp, stdio: 'ignore' });
    const run = (throwIn = '') =>
      execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
        cwd: temp,
        env: { ...process.env, CLAUDE_PROJECT_DIR: temp, RESTURA_STOP_CHECKS_TEST_THROW: throwIn },
        input: JSON.stringify({ session_id: 's', hook_event_name: 'Stop' }),
        encoding: 'utf8',
      });
    // Emission itself fails: nothing reaches Claude, so nothing may be marked seen.
    expect(run('emit')).toBe('');
    expect(run()).toContain('run the `verify` skill');
  });

  it('stays quiet once a passing verify stamp covers the current content, and fires again after an edit', async () => {
    const { contentSignature, VERIFY_STAMP } = await import('../.claude/hooks/_shared.mjs');
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-stamp-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'src'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    writeFileSync(join(temp, 'src', 'changed.ts'), 'export const changed = true;\n');
    writeFileSync(join(temp, '.gitignore'), '.claude/\n');
    execFileSync('git', ['init'], { cwd: temp, stdio: 'ignore' });
    execFileSync('git', ['add', 'src/changed.ts'], { cwd: temp, stdio: 'ignore' });
    writeFileSync(
      join(temp, '.git', VERIFY_STAMP),
      JSON.stringify({ ok: true, signature: contentSignature(['src/changed.ts'], temp) })
    );
    const run = () =>
      execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
        cwd: temp,
        env: { ...process.env, CLAUDE_PROJECT_DIR: temp },
        input: JSON.stringify({ session_id: 's', hook_event_name: 'Stop' }),
        encoding: 'utf8',
      });
    expect(run()).toBe('');

    writeFileSync(join(temp, 'src', 'changed.ts'), 'export const changed = false;\n');
    expect(run()).toContain('run the `verify` skill');
  });

  it('asks for the judge only once the checks pass on a high-risk path', async () => {
    const { contentSignature, VERIFY_STAMP } = await import('../.claude/hooks/_shared.mjs');
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-judge-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'worker'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    writeFileSync(join(temp, '.gitignore'), '.claude/\n');
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: temp,
        stdio: 'ignore',
      });
    git('init', '-b', 'main');
    git('add', '.gitignore');
    git('commit', '-m', 'base');
    git('checkout', '-b', 'feature');
    writeFileSync(join(temp, 'worker', 'auth.ts'), 'export const a = 1;\n');
    const run = (judgeGate = 'observe') =>
      execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
        cwd: temp,
        env: { ...process.env, CLAUDE_PROJECT_DIR: temp, RESTURA_JUDGE_GATE: judgeGate },
        input: JSON.stringify({ session_id: 's', hook_event_name: 'Stop' }),
        encoding: 'utf8',
      });
    const reason = (out: string) => (out ? (JSON.parse(out) as { reason: string }).reason : '');

    // Checks not run yet: verify reminder, no judge reminder.
    let r = reason(run());
    expect(r).toContain('run the `verify` skill');
    expect(r).not.toContain('judge reminder');

    // Checks pass on uncommitted work. With the judge gate enforced, the commit
    // gate will ask before any commit, so the reminder waits for finished work.
    let sig = contentSignature(['worker/auth.ts'], temp);
    writeFileSync(join(temp, '.git', VERIFY_STAMP), JSON.stringify({ ok: true, signature: sig }));
    expect(run('enforce')).toBe('');

    // Under the default observe gate nothing else asks before a commit, so the
    // reminder fires on uncommitted work.
    r = reason(run());
    expect(r).toContain('judge reminder');
    expect(r).toContain('worker/auth.ts');

    // Enforced gate, new content, committed: now the judge is asked for.
    writeFileSync(join(temp, 'worker', 'auth.ts'), 'export const a = 2;\n');
    sig = contentSignature(['worker/auth.ts'], temp);
    writeFileSync(join(temp, '.git', VERIFY_STAMP), JSON.stringify({ ok: true, signature: sig }));
    git('add', 'worker/auth.ts');
    git('commit', '-m', 'finish');
    expect(reason(run('enforce'))).toContain('judge reminder');

    // A passing verdict quiets it.
    writeFileSync(
      join(temp, '.git', VERIFY_STAMP),
      JSON.stringify({ ok: true, signature: sig, judge: { verdict: 'pass', signature: sig } })
    );
    writeFileSync(join(temp, 'worker', 'auth.ts'), 'export const a = 2;\n'); // same content
    expect(run()).toBe('');
  });

  it('RESTURA_COMMIT_GATE=off silences the verify and judge reminders', () => {
    const temp = mkdtempSync(join(tmpdir(), 'restura-stop-hook-off-'));
    const hooksDir = join(temp, '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    mkdirSync(join(temp, 'src'), { recursive: true });
    cpSync(resolve(process.cwd(), '.claude/hooks/_shared.mjs'), join(hooksDir, '_shared.mjs'));
    cpSync(
      resolve(process.cwd(), '.claude/hooks/stop-checks.mjs'),
      join(hooksDir, 'stop-checks.mjs')
    );
    writeFileSync(join(temp, 'src', 'changed.ts'), 'export const changed = true;\n');
    writeFileSync(join(temp, '.gitignore'), '.claude/\n');
    execFileSync('git', ['init'], { cwd: temp, stdio: 'ignore' });
    const out = execFileSync('node', [join(hooksDir, 'stop-checks.mjs')], {
      cwd: temp,
      env: { ...process.env, CLAUDE_PROJECT_DIR: temp, RESTURA_COMMIT_GATE: 'off' },
      input: JSON.stringify({ session_id: 's', hook_event_name: 'Stop' }),
      encoding: 'utf8',
    });
    expect(out).toBe('');
  });
});
