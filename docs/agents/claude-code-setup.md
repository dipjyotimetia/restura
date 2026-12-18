# Claude Code setup for Restura

What the repo enforces on its own, and what each contributor or environment owner sets
outside it. Background: [harness-audit-2026-12-18-best-practices.md](../audits/harness-audit-2026-12-18-best-practices.md).

## What the repo already enforces

These load when Claude Code starts from the repo root, on your machine or in a cloud
session with this repo:

- `.claude/settings.json` denies reads of secret files and build output.
- `.claude/hooks/guard-bash.mjs` blocks `git add -A`, `gh pr merge --admin`, pushes from
  worktree agents, and the common git commands that discard uncommitted work
  (`git reset --hard`, path checkouts, `git restore`, `git clean`, `git stash drop`,
  `git worktree remove --force`). Prefix a command with `RESTURA_ALLOW_DISCARD=1` when
  discarding is really what you asked for. It sees command text only, so a script can
  still do any of this; the sandbox is the layer for that.
- `.claude/hooks/stop-checks.mjs` sends Claude back, once per distinct change, when no
  passing `verify` run covers it, and again for a judge verdict on high-risk paths.
- CI and the `main` ruleset are the only gate that applies to every PR, however it was
  made.

A rule written in `AGENTS.md` is still up to the model. If something must never happen,
make it a deny rule, a hook or a CI check.

## Your own `~/.claude/settings.json`

Auto mode reads its trust list only from your own settings. Keep `"$defaults"` in each
list, or your entries replace the built-in ones.

```json
{
  "autoMode": {
    "environment": [
      "$defaults",
      "Source control: github.com/dipjyotimetia/restura and its forks"
    ],
    "soft_deny": [
      "$defaults",
      "Running a release workflow, pushing a v* tag, or editing a GitHub ruleset needs an explicit request",
      "Deploying to Cloudflare production (wrangler deploy, wrangler pages deploy --branch main) needs an explicit request",
      "Publishing to npm, the Chrome Web Store, the VS Code Marketplace or a container registry needs an explicit request"
    ]
  },
  "permissions": {
    "deny": ["Read(~/.ssh/**)", "Read(~/.aws/**)", "Read(~/.config/gh/**)"]
  },
  "sandbox": {
    "enabled": true,
    "autoAllowBashIfSandboxed": false,
    "allowUnsandboxedCommands": false
  }
}
```

- The sandbox needs `bubblewrap` and `socat` on Linux and WSL2. Git over SSH does not work
  inside it, so push outside it or use an HTTPS token. Do not add the test runner or
  `docker *` to `sandbox.excludedCommands`.
- Optional: put `"Bash(git push *)"` in your own `permissions.ask` to approve every push.
  Do not put it in the repo's settings, or cloud sessions stall waiting for you.
- Remove stale allow rules in your local settings file (settings.local.json, gitignored) that predate auto mode:
  a specific rule such as `Bash(git push *)` skips the classifier and also matches
  `git push --force`.
- Check the result with `/permissions` in a new session.

## Cloud environment

Cloud sessions and project threads run in a fresh clone with Node 22. Set the environment's
setup script to install Restura's toolchain:

```bash
if [ -f restura/scripts/cloud-setup.sh ]; then bash restura/scripts/cloud-setup.sh; fi
```

[`scripts/cloud-setup.sh`](../../scripts/cloud-setup.sh) reads the pins from `.nvmrc` and
`package.json`, downloads Node from nodejs.org and checks it against `SHASUMS256.txt`,
points the image's `node`, `npm` and `npx` at it (the image's own binary stays as
`/opt/node22/bin/node.image`, and its other global tools keep working), and runs
`npm ci --ignore-scripts`. Prefer Limited network access with package managers allowed,
plus `nodejs.org` and only the other hosts sessions need. Keep real secrets out of
environment variables; use network secrets.

## Project instructions (Claude projects)

Project threads do not load the repo's deny rules or hooks, so the project instructions
are prompts and CI is the hard gate. Suggested text:

```text
This project is for Restura (github.com/dipjyotimetia/restura).
You're done when the verify skill (.claude/skills/verify/SKILL.md) passes for your change;
include its output when you report back.
REVIEW.md, CODEOWNERS, .github/workflows/ and the ratchet baselines decide what passes;
don't edit them to get green. If one looks wrong, or you can't reach something you need,
stop and say what's blocking you instead of working around it.
Ask me before anything that leaves the repo: a deploy, a release, a publish, or a message.
Open a PR when you're done and leave the merge to me.
```
