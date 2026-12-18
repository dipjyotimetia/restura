import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const HOOK = resolve(process.cwd(), '.claude/hooks/guard-bash.mjs');
const MAIN_CWD = '/repo';
const WORKTREE_CWD = '/repo/.claude/worktrees/agent-abc';

interface Decision {
  denied: boolean;
  reason: string;
}

function run(
  command: unknown,
  opts: { cwd?: string; env?: Record<string, string>; raw?: string } = {}
): Decision {
  const env = { ...process.env, ...opts.env };
  if (!opts.env?.RESTURA_ALLOW_ADMIN) delete env.RESTURA_ALLOW_ADMIN;
  if (!opts.env?.RESTURA_ALLOW_DISCARD) delete env.RESTURA_ALLOW_DISCARD;
  const input =
    opts.raw ??
    JSON.stringify({
      session_id: 'test',
      cwd: opts.cwd ?? MAIN_CWD,
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
    });
  const out = execFileSync('node', [HOOK], { input, env, encoding: 'utf8' });
  if (!out.trim()) return { denied: false, reason: '' };
  const parsed = JSON.parse(out) as {
    hookSpecificOutput?: {
      hookEventName?: string;
      permissionDecision?: string;
      permissionDecisionReason?: string;
    };
  };
  expect(parsed.hookSpecificOutput?.hookEventName).toBe('PreToolUse');
  return {
    denied: parsed.hookSpecificOutput?.permissionDecision === 'deny',
    reason: parsed.hookSpecificOutput?.permissionDecisionReason ?? '',
  };
}

describe('guard-bash hook: git add', () => {
  it.each([
    'git add -A',
    'git add --all',
    'git add .',
    'git add ./',
    'git add -vA',
    'git -C /some/path add -A',
    'git -C sub add .',
    'cd src && git add -A',
    'npm test && git add . && git commit -m x',
    'npm test; git add --all',
    'false || git add -A',
    'echo hi | git add -A',
    'npm test\ngit add -A',
    '(cd src && git add .)',
    'FOO=1 git add -A',
    'bash -c "git add -A"',
    'git --no-pager add -A',
  ])('denies %j', (cmd) => {
    const d = run(cmd);
    expect(d.denied).toBe(true);
    expect(d.reason).toMatch(/explicit paths/i);
  });

  it.each([
    'git add ./src/x.ts',
    'git add .claude/foo',
    'git add src/a.ts tests/b.test.ts',
    'echo "git add -A"',
    "echo 'git add .'",
    'git commit -m "do not git add -A"',
    'git log --all',
    'git status',
    'grep -r "git add ." docs',
  ])('allows %j', (cmd) => {
    expect(run(cmd).denied).toBe(false);
  });
});

describe('guard-bash hook: gh pr merge --admin', () => {
  it.each([
    'gh pr merge 12 --admin --squash',
    'gh pr merge --squash --admin 12',
    'git fetch && gh pr merge 3 --admin',
  ])('denies %j', (cmd) => {
    const d = run(cmd);
    expect(d.denied).toBe(true);
    expect(d.reason).toContain('gh pr merge <n> --auto --squash');
    expect(d.reason).toContain('RESTURA_ALLOW_ADMIN=1');
  });

  it('allows with inline env override', () => {
    expect(run('RESTURA_ALLOW_ADMIN=1 gh pr merge 12 --admin --squash').denied).toBe(false);
  });

  it('inline override only applies to its own segment', () => {
    expect(run('RESTURA_ALLOW_ADMIN=1 echo ok && gh pr merge 12 --admin').denied).toBe(true);
  });

  it('allows with process env override', () => {
    expect(run('gh pr merge 12 --admin', { env: { RESTURA_ALLOW_ADMIN: '1' } }).denied).toBe(false);
  });

  it.each(['gh pr merge 12 --auto --squash', 'echo "gh pr merge 1 --admin"', 'gh pr view 12'])(
    'allows %j',
    (cmd) => {
      expect(run(cmd).denied).toBe(false);
    }
  );
});

describe('guard-bash hook: discarding uncommitted work', () => {
  it.each([
    'git reset --hard',
    'git reset --hard origin/main',
    'git checkout -- src/a.ts',
    'git checkout HEAD -- src/a.ts',
    'git checkout .',
    'git checkout -f main',
    'git switch --discard-changes main',
    'git switch -f main',
    'git restore src/a.ts',
    'git restore .',
    'git restore --source=HEAD~1 src/a.ts',
    'git restore --staged --worktree src/a.ts',
    'git restore -SW src/a.ts',
    'git clean -fd',
    'git clean -xfd',
    'git stash drop',
    'git stash drop stash@{1}',
    'git stash clear',
    'git stash -q drop',
    'git reset --har',
    'git checkout --ours src/a.ts',
    'git checkout -p',
    'git checkout -qf main',
    'git checkout -fb x',
    'git switch -qf main',
    'git clean -fd -e -n',
    'git worktree remove --force .claude/worktrees/a',
    'git worktree remove -f x',
    "git checkout '*.ts'",
    "git checkout ':(glob)**/*.ts'",
    'git checkout --fo main',
    'git checkout --ou src/a.ts',
    'git clean -fd --exclude -n',
    'git switch -t -f origin/main',
    'git -C sub reset --hard',
    'npm test && git checkout -- .',
    "sh -c 'git checkout -- .'",
    'bash -c "git clean -fdx"',
  ])('denies %j', (cmd) => {
    const d = run(cmd);
    expect(d.denied).toBe(true);
    expect(d.reason).toContain('git stash push -- <path>');
    expect(d.reason).toContain('RESTURA_ALLOW_DISCARD=1');
  });

  it.each([
    'git reset',
    'git reset --soft HEAD~1',
    'git reset HEAD src/a.ts',
    'git checkout main',
    'git checkout -b feat/x',
    'git checkout -',
    'git checkout main --',
    'git checkout -b feat/x origin/main',
    'git switch -c feat/x origin/main',
    'git worktree remove .claude/worktrees/a',
    'git clean -n -e foo',
    'git checkout main 2>/dev/null',
    'git checkout main 2>&1 | tail -5',
    'git checkout -q main >/dev/null 2>&1',
    'git checkout main > /dev/null',
    'git checkout main </dev/null',
    'git checkout main &>/dev/null',
    'RESTURA_ALLOW_DISCARD=1 bash -c "git reset --hard"',
    'git switch main',
    'git switch -c feat/x',
    'git restore --staged src/a.ts',
    'git restore -S src/a.ts',
    'git clean -n',
    'git clean -fdn',
    'git clean --dry-run -fd',
    'git stash',
    'git stash push -- src/a.ts',
    'git stash pop',
    'git stash list',
    'echo "git reset --hard"',
  ])('allows %j', (cmd) => {
    expect(run(cmd).denied).toBe(false);
  });

  it('allows with inline env override', () => {
    expect(run('RESTURA_ALLOW_DISCARD=1 git checkout -- src/a.ts').denied).toBe(false);
  });

  it('inline override only applies to its own segment', () => {
    expect(run('RESTURA_ALLOW_DISCARD=1 echo ok && git reset --hard').denied).toBe(true);
  });

  it('allows with process env override', () => {
    expect(run('git clean -fd', { env: { RESTURA_ALLOW_DISCARD: '1' } }).denied).toBe(false);
  });

  it('treats a lone checkout word that exists on disk as a path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-discard-'));
    writeFileSync(join(dir, 'a.ts'), '');
    mkdirSync(join(dir, 'docs'));
    expect(run('git checkout a.ts', { cwd: dir }).denied).toBe(true);
    expect(run('git checkout main', { cwd: dir }).denied).toBe(false);
    // A folder with no branch of that name is a path; trailing `/` and `:` magic always are.
    expect(run('git checkout docs', { cwd: dir }).denied).toBe(true);
    expect(run('git checkout docs/', { cwd: dir }).denied).toBe(true);
    expect(run('git checkout :/docs', { cwd: dir }).denied).toBe(true);
    expect(run('git checkout :!docs', { cwd: dir }).denied).toBe(true);
  });

  it('allows checking out a branch that shares its name with a folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-discard-branch-'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
    git('branch', 'docs');
    mkdirSync(join(dir, 'docs'));
    expect(run('git checkout docs', { cwd: dir }).denied).toBe(false);
    expect(run('git checkout docs/', { cwd: dir }).denied).toBe(true);
  });
});

describe('guard-bash hook: push / PR from worktrees', () => {
  it.each([
    'git push',
    'git push -u origin chore/x',
    'gh pr create --fill',
    'npm test && git push',
  ])('denies %j from a .claude/worktrees cwd', (cmd) => {
    const d = run(cmd, { cwd: WORKTREE_CWD });
    expect(d.denied).toBe(true);
    expect(d.reason).toMatch(/orchestrator/i);
  });

  it.each([
    'cd /repo/.claude/worktrees/agent-x && git push',
    'cd .claude/worktrees/agent-x && gh pr create',
    'git -C /repo/.claude/worktrees/agent-x push',
  ])('denies %j targeting a worktree from the main checkout', (cmd) => {
    expect(run(cmd, { cwd: MAIN_CWD }).denied).toBe(true);
  });

  it.each(['git push', 'gh pr create --fill', 'echo "git push"'])(
    'allows %j from the main checkout',
    (cmd) => {
      expect(run(cmd, { cwd: MAIN_CWD }).denied).toBe(false);
    }
  );

  it('allows non-push git commands inside worktrees', () => {
    expect(run('git status && git commit -m x', { cwd: WORKTREE_CWD }).denied).toBe(false);
  });

  it('cd out of the worktree before push is allowed', () => {
    expect(run('cd /repo && git push', { cwd: WORKTREE_CWD }).denied).toBe(false);
  });
});

describe('guard-bash hook: fail open', () => {
  it.each([
    ['garbage stdin', 'not json'],
    ['empty stdin', ''],
    ['missing command', JSON.stringify({ tool_name: 'Bash', tool_input: {} })],
    ['non-string command', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 42 } })],
    ['unterminated quote', JSON.stringify({ tool_input: { command: 'echo "git add -A' } })],
  ])('allows on %s', (_name, raw) => {
    expect(run(undefined, { raw }).denied).toBe(false);
  });
});

describe('guard-bash hook: review-round bypasses', () => {
  it.each([
    'gh -R a/b pr merge 5 --admin',
    'gh --repo a/b pr merge 5 --admin',
    'gh --repo=a/b pr merge 5 --admin',
    'gh --hostname github.com pr merge 5 --admin',
    'gh pr merge 5 --admin=true',
  ])('denies gh admin merge with global flags: %j', (cmd) => {
    expect(run(cmd).denied).toBe(true);
  });

  it('allows --admin=false', () => {
    expect(run('gh pr merge 5 --auto --admin=false').denied).toBe(false);
  });

  it.each(['gh -R a/b pr create', 'gh --repo=a/b pr create --fill'])(
    'denies %j from a worktree cwd',
    (cmd) => {
      expect(run(cmd, { cwd: WORKTREE_CWD }).denied).toBe(true);
    }
  );

  it('denies git add -A after a heredoc whose body has an apostrophe', () => {
    const cmd = "git commit -F - <<'EOF'\nfix: don't drop\nEOF\ngit add -A";
    expect(run(cmd).denied).toBe(true);
  });

  it.each([
    "cat <<'EOF' > f\ngit add -A is bad\nEOF",
    'cat <<EOF > f\ngit add .\nEOF',
    'cat <<-"END"\n\tgit push\n\tEND',
  ])('allows heredoc bodies that merely mention commands: %j', (cmd) => {
    expect(run(cmd, { cwd: WORKTREE_CWD }).denied).toBe(false);
  });

  it('a quoted "<<X" does not swallow the following lines', () => {
    expect(run('echo "<<X"\ngit add -A').denied).toBe(true);
  });

  it('allows the $(cat <<EOF) commit-message idiom mentioning git add -A', () => {
    const cmd = "git commit -m \"$(cat <<'EOF'\nmsg: don't git add -A\nEOF\n)\"";
    expect(run(cmd).denied).toBe(false);
  });

  it('denies a heredoc fed to a shell', () => {
    expect(run("bash <<'EOF'\ngit add -A\nEOF").denied).toBe(true);
  });

  it('falls back to a conservative scan on tokenizer errors', () => {
    expect(run("echo 'unterminated && git add -A\ngit add --all").denied).toBe(true);
  });

  it.each([
    'echo `git add -A`',
    'echo "$(git add -A)"',
    'echo "`git add -A`"',
    'eval "git add -A"',
    'eval git add -A',
    'xargs git add -A',
    'xargs -n 1 -I {} git add -A',
    'timeout 5 git add -A',
    'timeout -s KILL 5 git add -A',
    'nice git add -A',
    'nice -n 10 git add -A',
    'nohup git add -A',
    'command git add -A',
    'env -i FOO=1 git add -A',
    'bash <<< "git add -A"',
    'bash -c "timeout 5 gh -R a/b pr merge 1 --admin"',
  ])('denies execution form %j', (cmd) => {
    expect(run(cmd).denied).toBe(true);
  });

  it.each([
    'git add *',
    'git add :/',
    'git add -u',
    'git add -u .',
    'git add --update .',
    'git add -n .',
    'git add --dry-run -A',
    'git add -p .',
    'git add --patch .',
    "echo 'eval git add -A'",
  ])('allows %j', (cmd) => {
    expect(run(cmd).denied).toBe(false);
  });

  it.each(['git add -f .', 'git add --force -A'])('still denies %j', (cmd) => {
    expect(run(cmd).denied).toBe(true);
  });
});

describe('guard-bash hook: bot-review round (PR #1185)', () => {
  it.each([
    'for f in a b; do git add -A; done',
    'while true; do git add -A; done',
    'until false; do git add .; done',
    'if true; then git add -A; fi',
    'if false; then :; else git add -A; fi',
    'if false; then :; elif true; then git add -A; fi',
    '{ git add -A; }',
    '! git add -A',
    '( git add -A )',
    'time git add -A',
    'case x in x) git add -A ;; esac',
  ])('denies git add behind a shell reserved word: %j', (cmd) => {
    expect(run(cmd).denied).toBe(true);
  });

  it.each(['if true; then git push; fi', 'for r in a; do git push; done', '{ git push; }'])(
    'denies %j from a worktree cwd',
    (cmd) => {
      expect(run(cmd, { cwd: WORKTREE_CWD }).denied).toBe(true);
    }
  );

  it.each(['if true; then git status; fi', 'for f in a; do echo "git add -A"; done'])(
    'allows harmless compound command %j',
    (cmd) => {
      expect(run(cmd).denied).toBe(false);
    }
  );

  it.each([
    'cd "$(pwd)" && git push',
    'cd "" && git push',
    'cd $HOME/x && git push',
    'cd `pwd` && git push',
    'cd ~someone && git push',
  ])('unresolvable cd target keeps the worktree dir: %j', (cmd) => {
    expect(run(cmd, { cwd: WORKTREE_CWD }).denied).toBe(true);
  });

  it.each([
    "sudo bash <<'EOF'\ngit add -A\nEOF",
    "env bash <<'EOF'\ngit add -A\nEOF",
    "FOO=1 bash <<'EOF'\ngit add -A\nEOF",
    "exec bash <<'EOF'\ngit add -A\nEOF",
    "timeout 5 sh <<'EOF'\ngit add -A\nEOF",
  ])('denies a heredoc fed to a wrapped shell: %j', (cmd) => {
    expect(run(cmd).denied).toBe(true);
  });

  it.each([
    'git commit -m "$(cat <<\'EOF\'\nfix (unbalanced paren and `backtick\nEOF\n)"',
    'git commit -m "$(cat <<\'EOF\'\nfix: never git add -A\nEOF\n)"',
  ])('allows a heredoc inside "$(…)": %j', (cmd) => {
    expect(run(cmd).denied).toBe(false);
  });

  it.each([
    'FOO="a b" bash <<\'EOF\'\ngit add -A\nEOF',
    "FOO='a b' sudo -E bash <<'EOF'\ngit add -A\nEOF",
    'A="x y" B=1 env bash <<\'EOF\'\ngit add -A\nEOF',
    'echo ok && FOO="a b" bash <<\'EOF\'\ngit add -A\nEOF',
  ])('denies a heredoc fed to a shell behind quoted env values: %j', (cmd) => {
    expect(run(cmd).denied).toBe(true);
  });

  it('treats the body as a script when the heredoc prefix cannot be tokenized', () => {
    expect(run('echo "unterminated <<EOF\ngit add -A\nEOF').denied).toBe(true);
  });

  it('still allows a quoted-env heredoc fed to a non-shell', () => {
    expect(run('FOO="a b" cat <<\'EOF\'\ngit add -A\nEOF').denied).toBe(false);
  });
});

describe('guard-bash hook: commit gate', () => {
  function repo(): string {
    const temp = mkdtempSync(join(tmpdir(), 'restura-commit-gate-'));
    mkdirSync(join(temp, 'src'), { recursive: true });
    writeFileSync(join(temp, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(temp, '.gitignore'), '.claude/\n');
    execFileSync('git', ['init'], { cwd: temp, stdio: 'ignore' });
    return temp;
  }

  function gate(
    temp: string,
    command: string,
    mode?: string,
    session = 'sess-gate',
    judgeMode?: string,
    cwd = temp
  ): Decision {
    const env: Record<string, string | undefined> = { ...process.env, CLAUDE_PROJECT_DIR: temp };
    delete env.RESTURA_COMMIT_GATE;
    delete env.RESTURA_JUDGE_GATE;
    delete env.RESTURA_ALLOW_ADMIN;
    if (mode) env.RESTURA_COMMIT_GATE = mode;
    if (judgeMode) env.RESTURA_JUDGE_GATE = judgeMode;
    const out = execFileSync('node', [HOOK], {
      input: JSON.stringify({
        session_id: session,
        cwd,
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command },
      }),
      env,
      encoding: 'utf8',
    });
    if (!out.trim()) return { denied: false, reason: '' };
    const parsed = JSON.parse(out) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    return {
      denied: parsed.hookSpecificOutput?.permissionDecision === 'deny',
      reason: parsed.hookSpecificOutput?.permissionDecisionReason ?? '',
    };
  }

  const gateLog = (temp: string) => {
    const p = join(temp, '.claude', 'metrics', 'commit-gate.log');
    return existsSync(p)
      ? readFileSync(p, 'utf8')
          .trimEnd()
          .split('\n')
          .map((l) => l.split('\t').slice(1))
      : [];
  };

  it('observe (the default) allows an unverified commit and logs would-block', () => {
    const temp = repo();
    expect(gate(temp, 'git commit -m x').denied).toBe(false);
    expect(gateLog(temp)).toEqual([['sess-gate', 'observe', 'would-block', '1', 'verify']]);
  });

  it('enforce blocks an unverified commit, found through cd and sh -c too', () => {
    const temp = repo();
    const d = gate(temp, 'git commit -m x', 'enforce');
    expect(d.denied).toBe(true);
    expect(d.reason).toContain('verify:changed');
    expect(gate(temp, `cd ${temp} && sh -c "git commit -m y"`, 'enforce', 'other').denied).toBe(
      true
    );
  });

  it('enforce allows a commit whose content a passing verify run covers', async () => {
    const { contentSignature, VERIFY_STAMP } = await import('../.claude/hooks/_shared.mjs');
    const temp = repo();
    writeFileSync(
      join(temp, '.git', VERIFY_STAMP),
      JSON.stringify({ ok: true, signature: contentSignature(['src/a.ts'], temp) })
    );
    expect(gate(temp, 'git commit -m x', 'enforce').denied).toBe(false);
    expect(gateLog(temp)).toEqual([['sess-gate', 'enforce', 'pass', '1', '-']]);

    // Any later edit makes the stamp stale.
    writeFileSync(join(temp, 'src', 'a.ts'), 'export const a = 2;\n');
    expect(gate(temp, 'git commit -m x', 'enforce').denied).toBe(true);
  });

  it('enforce releases only the next commit after two blocks in one session', () => {
    const temp = repo();
    expect(gate(temp, 'git commit -m x', 'enforce').denied).toBe(true);
    expect(gate(temp, 'git commit -m x', 'enforce').denied).toBe(true);
    expect(gate(temp, 'git commit -m x', 'enforce').denied).toBe(false);
    // The release covers one commit; the count starts again after it.
    expect(gate(temp, 'git commit -m x', 'enforce').denied).toBe(true);
    expect(gateLog(temp).map((c) => c[2])).toEqual(['blocked', 'blocked', 'released', 'blocked']);
  });

  it('honours an inline RESTURA_SKIP_VERIFY=1 and the off mode, and ignores --dry-run', () => {
    const temp = repo();
    expect(gate(temp, 'RESTURA_SKIP_VERIFY=1 git commit -m x', 'enforce').denied).toBe(false);
    expect(gate(temp, 'git commit -m x', 'off').denied).toBe(false);
    expect(gate(temp, 'git commit --dry-run', 'enforce').denied).toBe(false);
    expect(gateLog(temp).map((c) => c[2])).toEqual(['skipped']);
  });

  it('does not gate a commit with no changed code', () => {
    const temp = repo();
    execFileSync('git', ['add', 'src/a.ts', '.gitignore'], { cwd: temp, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], {
      cwd: temp,
      stdio: 'ignore',
    });
    writeFileSync(join(temp, 'README.md'), '# docs\n');
    expect(gate(temp, 'git commit -am docs', 'enforce').denied).toBe(false);
    expect(gateLog(temp)).toEqual([]);
  });

  it('high-risk paths also need a passing judge verdict for their current content', async () => {
    const { contentSignature, VERIFY_STAMP } = await import('../.claude/hooks/_shared.mjs');
    const temp = repo();
    mkdirSync(join(temp, 'shared', 'protocol'), { recursive: true });
    writeFileSync(join(temp, 'shared', 'protocol', 'sse.ts'), 'export const s = 1;\n');
    const files = ['shared/protocol/sse.ts', 'src/a.ts'];
    const stamp = (judge?: object) =>
      writeFileSync(
        join(temp, '.git', VERIFY_STAMP),
        JSON.stringify({ ok: true, signature: contentSignature(files, temp), judge })
      );

    // Checks pass, no judge: blocked with the judge reason.
    stamp();
    const d = gate(temp, 'git commit -m x', 'enforce', 'sess-gate', 'enforce');
    expect(d.denied).toBe(true);
    expect(d.reason).toContain('--record-judge');

    // A failing verdict does not count.
    const judgeSig = contentSignature(['shared/protocol/sse.ts'], temp);
    stamp({ verdict: 'fail', signature: judgeSig });
    expect(gate(temp, 'git commit -m x', 'enforce', 'sess-2', 'enforce').denied).toBe(true);

    // A passing verdict for the current content does.
    stamp({ verdict: 'pass', signature: judgeSig });
    expect(gate(temp, 'git commit -m x', 'enforce', 'sess-3', 'enforce').denied).toBe(false);

    // Editing the judged file makes the verdict stale (and the checks too).
    writeFileSync(join(temp, 'shared', 'protocol', 'sse.ts'), 'export const s = 2;\n');
    expect(gate(temp, 'git commit -m x', 'enforce', 'sess-4', 'enforce').denied).toBe(true);
    expect(gateLog(temp).map((c) => [c[2], c[4]])).toEqual([
      ['blocked', 'judge'],
      ['blocked', 'judge'],
      ['pass', '-'],
      ['blocked', 'verify'],
    ]);
  });

  it('a verified commit made from a subdirectory matches the stamp', async () => {
    const { contentSignature, VERIFY_STAMP } = await import('../.claude/hooks/_shared.mjs');
    const temp = repo();
    writeFileSync(
      join(temp, '.git', VERIFY_STAMP),
      JSON.stringify({ ok: true, signature: contentSignature(['src/a.ts'], temp) })
    );
    // payload cwd is the subdirectory, and `git -C` from the root too
    expect(gate(temp, 'git commit -m x', 'enforce', 's', undefined, join(temp, 'src')).denied).toBe(
      false
    );
    expect(gate(temp, 'git -C src commit -m x', 'enforce', 's').denied).toBe(false);
  });

  it('the judge stays in observe unless RESTURA_JUDGE_GATE says otherwise', async () => {
    const { contentSignature, VERIFY_STAMP } = await import('../.claude/hooks/_shared.mjs');
    const temp = repo();
    mkdirSync(join(temp, 'worker'), { recursive: true });
    writeFileSync(join(temp, 'worker', 'auth.ts'), 'export const w = 1;\n');
    writeFileSync(
      join(temp, '.git', VERIFY_STAMP),
      JSON.stringify({
        ok: true,
        signature: contentSignature(['src/a.ts', 'worker/auth.ts'], temp),
      })
    );
    expect(gate(temp, 'git commit -m x', 'enforce').denied).toBe(false);
    expect(gate(temp, 'git commit -m x', 'enforce', 's2', 'off').denied).toBe(false);
    expect(gateLog(temp)).toEqual([['sess-gate', 'observe', 'would-block', '1', 'judge']]);
    expect(gate(temp, 'git commit -m x', 'enforce', 's3', 'enforce').denied).toBe(true);
  });
});
