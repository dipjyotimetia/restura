# Agent harness review against Anthropic's guidance (2026-12-13)

Sources, fetched on 2026-12-13: Claude Code [best practices](https://code.claude.com/docs/en/best-practices),
[memory](https://code.claude.com/docs/en/memory) (CLAUDE.md and AGENTS.md loading),
[skills](https://code.claude.com/docs/en/skills), [subagents](https://code.claude.com/docs/en/sub-agents),
[tools reference](https://code.claude.com/docs/en/tools-reference), the Agent Skills
[authoring best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices)
and [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents).
Follows [harness-audit-2026-12-08.md](./harness-audit-2026-12-08.md); what that audit settled is not repeated.

Scope: `CLAUDE.md`/`AGENTS.md` (root and nested), `docs/agents/`, `.agents/skills/`, `.claude/agents/`,
`.claude/settings.json`, `.claude/hooks/`.

## Already in line

- **Instruction loading.** Root and every nested `CLAUDE.md` is exactly `@AGENTS.md`. With a
  `CLAUDE.md` present, Claude Code reads `CLAUDE.md` files only (the default
  `claude-md-or-agents-md` mode), so these imports are what make the nested `AGENTS.md` load on
  demand. `tests/agent-docs-parity.test.ts` holds this and the size budgets (root at most 2200
  bytes, nested at most 1000; the guidance is "under 200 lines").
- **Content matches the code.** `npm run docs:claims` passes: every backticked path and `npm run`
  script in the agent docs, skills and agent prompts exists. `npm run skills:check` passes.
- **What goes where.** Procedures are skills, rules that need no exceptions are hooks and deny
  rules (`guard-bash`, `guard-generated-files`, the `.env` and build-output deny list), and the
  "done means verified" check is a Stop hook. Root `AGENTS.md` lists commands and invariants, not
  architecture, as the best-practices page asks.
- **Skills.** Every `SKILL.md` is under 200 lines (the limit is 500), references are one level
  deep, and descriptions say what the skill does and when to use it, within 1024 characters.
  Side-effect skills scope their tools with `allowed-tools`.
- **Subagents.** The three reviewers have read-only `tools` (Read, Grep, Glob, Bash), and the
  docs steward runs on `model: sonnet`.

## Fixed here

| # | Finding | Change |
|---|---|---|
| 1 | Five skills list `Task` in `allowed-tools`. The subagent tool is `Agent` (renamed in Claude Code 2.1.63). `Task` is documented as an alias only for settings and agent definitions, and `babysit-prs` and `triage-maintenance` listed only `Task`, so starting a subagent from them could prompt for permission. | `Task` replaced by `Agent` in `babysit-prs`, `batch-ship`, `code-review`, `ship-check`, `triage-maintenance`. `ship-check`'s fan-out step now says "Agent calls". |
| 2 | `restura-docs-steward` step 1 says to read `references/docs-parity.md`, which does not exist. The paragraph above it gives the real path. `docs:claims` misses it because `references/` is not a top-level folder. | Step 1 names `.agents/skills/restura-docs-steward/docs-parity.md`. |
| 3 | `restura-parity-checker`'s description ended in a broken fragment ("Complements This is the after-the-fact reviewer."). Its brief described two harnesses plus the CLI, while `AGENTS.md` names four backends and says the fix belongs in `shared/protocol/`. | Fragment removed, with no trigger words changed. The opening paragraph names the Worker, self-host Node, Electron and CLI backends, and says logic copied into one adapter is a finding. |
| 4 | A comment in `scripts/routing-eval.mjs` had the rename backwards ("Agent is its newer alias"). | Comment corrected. The eval still allows both names. |

## Not changed: needs an eval or a decision (ADR 0033)

- **The security auditor's brief is 432 lines (about 41 KB) in one file.** It is a subagent
  system prompt, so it costs nothing until the auditor runs. But every run loads all of sections
  A to K, even when the diff touches one surface. Progressive disclosure would keep the core
  invariants, workflow and false-positive filter in the agent file, and move each surface section
  into its own file under `.agents/skills/restura-security-auditor/`, which the auditor reads only
  for the surfaces the diff touches. This changes what the reviewer sees, so it should go through
  the harness regression gate.
- **Skills with side effects can start on their own.** The guidance is
  `disable-model-invocation: true` for workflows with side effects. `batch-ship` pushes, opens PRs
  and enables auto-merge, and `babysit-prs` force-pushes. Both rely on the
  description to avoid misfires. Turning model invocation off would also stop `/loop` and scheduled
  tasks from starting them, and it removes them from the routing suite, so it is a routing change.
- **First-person descriptions.** `babysit-prs` says "check my open PRs". The authoring guide asks
  for third person. Left alone because description edits are routing changes.

## Nits, left as they are

- `.claude/settings.json` hook matchers list `MultiEdit`, which is no longer a Claude Code tool.
  This is harmless (an extra alternative in a regex). Editing it makes `verify` flag a harness
  change, which is not worth it on its own.
- The Codex mirror skills (`.agents/skills/restura-*`) point to `.claude/agents/*.md`, and the docs
  steward then points to `docs-parity.md`. That is two levels of references. It is acceptable
  because each mirror is a five-line pointer.
