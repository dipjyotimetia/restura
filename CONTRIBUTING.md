# Contributing to Restura

Thank you for your interest in contributing to Restura! This document provides guidelines and information for contributors.

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Getting Started](#getting-started)
- [Development Setup](#development-setup)
- [Project Structure](#project-structure)
- [Development Workflow](#development-workflow)
- [Coding Standards](#coding-standards)
- [Testing Guidelines](#testing-guidelines)
- [Pull Request Process](#pull-request-process)
- [Adding a dependency](#adding-a-dependency)
- [Issue Reporting](#issue-reporting)

## Code of Conduct

By participating in this project, you agree to abide by our [Code of Conduct](CODE_OF_CONDUCT.md). Please read it before contributing.

## Getting Started

### Prerequisites

- **Node.js** 24.18.0 (`.nvmrc`). `scripts/verify-toolchain.mjs` compares with `!==`, so a newer 24.x is refused too. `package.json` `engines.node` is `>=24`, which is the runtime floor, not the install gate.
- **npm** 12.1.0 (the same check; `npm ci` runs it from `preinstall`)
- **Git**

### Quick Start

```bash
# Clone the repository
git clone https://github.com/dipjyotimetia/restura.git
cd restura

# Install dependencies
npm ci

# Local Worker settings (development mode + local auth bypass). Without this
# file the Worker runs as production and every request fails with a 503.
cp .dev.vars.example .dev.vars

# Start development server
npm run dev
```

#### npm 12 and dependency install scripts

`scripts/verify-toolchain.mjs` pins npm to `12.1.0`. npm 12 blocks dependency install scripts by default, so native and binary packages only get their binaries if they are listed in the `allowScripts` field of the root `package.json` (esbuild, workerd, protobufjs, fsevents, `electron-winstaller`, `@vscode/vsce-sign`). That allowlist is committed, so `npm ci` works out of the box. `npm run lockfile:check` (part of `validate`) fails if any lockfile entry with an install script has no `allowScripts` decision, so a dependency bump can't add one unnoticed.

- If `npm ci` ends with an `install-scripts ... blocked` warning after a dependency bump, review with `npm install-scripts ls`. Read what the script does, then record the decision: `npm install-scripts approve <pkg> --no-allow-scripts-pin` if the package needs it, or `npm install-scripts deny <pkg>` if it works without it. Commit the `package.json` change; reviewers treat it as a security change (see [Adding a dependency](#adding-a-dependency)).
- `electron` is not in `allowScripts`, so `npm ci` does not run its installer. The `electron` package downloads the binary the first time it is loaded (`npm run electron:dev`, desktop e2e, `RESTURA_SMOKE=1`). You do not need to run `node node_modules/electron/install.js` first.
- If you installed with `--ignore-scripts` or an older allowlist, repair with `npm rebuild esbuild workerd protobufjs fsevents`.
- **Optional, stricter local setup** (what CI does): `npm ci --ignore-scripts`, then `npm rebuild` only what you need. Nothing in the dev loop requires install scripts: prebuilt binaries arrive as optional dependencies and Electron downloads itself on first launch. Add `electron-winstaller` to the rebuild only if you package desktop installers locally.

## Development Setup

### Web Client

```bash
# Install dependencies
npm ci

# Local Worker settings, once (see Quick start above)
cp .dev.vars.example .dev.vars

# Start Vite dev server + Cloudflare Worker locally (port 5173)
npm run dev

# Run type checking (renderer)
npm run type-check

# Type-check Electron main process
npx tsc --noEmit -p electron/tsconfig.json

# Type-check Worker
npx tsc --noEmit -p worker/tsconfig.json

# Run linting
npm run lint

# Run tests
npm run test

# Type-check every project (renderer, Worker, Electron, CLI, extensions) — what CI runs
npm run type-check:all

# Core product gate: static policy (type-check:all, lint, architecture, codegen checks),
# root + workspace tests, and web / Docker / Electron / extension builds + size limits
npm run validate
```

### Electron Desktop App

```bash
# Development mode
npm run electron:dev

# Installer for the OS you are on (electron-builder with no --mac/--win/--linux)
npm run electron:dist
# One OS explicitly: npm run electron:dist:mac | :win | :linux
```

## Project Structure

```
restura/
├── src/                  # Renderer source (shared by web and desktop)
│   ├── features/        # Feature modules (co-located components, hooks, stores)
│   │   ├── http/        # HTTP/REST
│   │   ├── grpc/        # gRPC with reflection
│   │   ├── graphql/     # GraphQL
│   │   ├── websocket/   # WebSocket
│   │   ├── socketio/    # Socket.IO
│   │   ├── sse/         # Server-Sent Events
│   │   ├── kafka/       # Kafka producer/consumer (desktop only)
│   │   ├── mqtt/        # MQTT (desktop only)
│   │   ├── mcp/         # Model Context Protocol
│   │   ├── ai/          # AI assistant (chat + request context)
│   │   ├── ai-lab/      # LLM / prompt eval workbench (desktop only)
│   │   ├── mcp-server/  # Restura-as-MCP-server surface
│   │   ├── workflows/   # Request chaining
│   │   ├── collections/ # Collections + importers/exporters
│   │   ├── environments/# Environment variables
│   │   ├── registry/    # Service/schema registry
│   │   ├── contracts/   # OpenAPI contract testing
│   │   ├── auth/        # Authentication config
│   │   ├── sync/        # S3-compatible bucket sync of collections
│   │   ├── share/       # Encrypted share links for collections
│   │   ├── settings/    # Settings drawer and its sections
│   │   └── scripts/     # Pre/post scripts (QuickJS sandbox)
│   ├── components/
│   │   ├── ui/          # Radix UI primitives (shadcn/ui patterns)
│   │   ├── shared/      # Shared components
│   │   └── providers/   # PlatformProvider, ThemeProvider
│   ├── routes/          # React Router route components
│   └── lib/shared/      # Utilities, storage, platform detection
├── shared/              # Backend-agnostic protocol + capture cores
├── worker/              # Shared Hono app — Cloudflare Worker + self-hosted Node
├── electron/            # Electron main process
├── extension/           # Browser capture (chrome/) + VS Code (vscode/) extensions
├── cli/                 # restura-cli — run collections, workflows, and agent suites in CI
├── e2e/                 # Playwright suite for the web app
├── e2e-electron/        # Playwright suite for the desktop app
├── echo/                # Echo test server (Cloudflare Worker)
├── echo-local/          # Local full-protocol test stack used by e2e and desktop testing
├── evals/               # Harness, routing and build evals (ADR 0033)
├── docs-site/           # Public docs site (Astro, own install)
├── site/                # Landing page
├── vendor/              # Vendored OpenCollection and Postman schemas (type-generator inputs)
├── tests/               # Test setup and fixtures
├── scripts/             # Build utilities
└── docs/                # Documentation
```

## Development Workflow

### Branch Naming Convention

- `feature/` - New features
- `fix/` - Bug fixes
- `docs/` - Documentation updates
- `refactor/` - Code refactoring
- `test/` - Test additions or fixes
- `chore/` - Maintenance tasks

Example: `feature/add-graphql-support`

### Git hooks

Husky installs two hooks on `npm install`:

- **pre-commit** runs `scripts/guard-staged.mjs` and then lint-staged (Biome).
  The guard rejects staged entries that only make sense on your machine: new
  symlinks (only relative links under `.claude/skills/` are allowed), any
  `node_modules` path, `.dev.vars`, `*.snap` files (the repo gitignores
  `*.snap`, so a snapshot that passes locally is missing in CI; use
  `toMatchInlineSnapshot()`), and added lines containing an absolute path to
  your checkout.
- **pre-push** runs `npm run type-check:related` (the tsconfig projects your
  branch touched: the renderer always, plus Electron, Worker, CLI, echo,
  extensions or tooling as needed; every project when `shared/` or a root
  config changed), `npm run architecture:check`, `npm run capabilities:check`,
  `npm run biome:ci`, and `vitest related` for the
  files your branch changed since its merge-base with `origin/main` (the full
  suite if the Vitest config/setup changed). The full
  `test:coverage` budget is enforced by CI on every PR and re-run on top of
  current `main` by the merge lane (see [docs/CI_CD.md](docs/CI_CD.md)). To run
  it locally before pushing, use `RESTURA_PREPUSH_FULL=1 git push`.

`git commit --no-verify` / `git push --no-verify` bypass the hooks; keep that
for deliberate exceptions.

### Working in git worktrees

Parallel work (including agent sessions) should use one git worktree per
branch. After `git worktree add <path> -b <branch> origin/main`, run from the
new worktree:

```bash
npm run worktree:setup            # or: npm run worktree:setup -- <worktreePath>
npm run worktree:setup -- --hooks # also give this worktree its own git hooks
```

It symlinks every `node_modules` the main checkout has installed (root,
`cli/`, `extension/*`, `docs-site/`), copies `.dev.vars`, checks every link is
gitignored, and is safe to re-run. It refuses to run in the main checkout.
Husky records `core.hooksPath` in the shared repo config, so by default a
worktree runs the **main checkout's** `.husky/*` scripts; the setup output
flags that, and `--hooks` switches the worktree to its own hooks via a
per-worktree `core.hooksPath` (this enables the local-only
`extensions.worktreeConfig` repo setting).

When the branch has merged, `npm run worktree:prune` lists every linked
worktree with a keep/prune verdict, and `-- --apply --branches` removes those
that are clean and merged (it never touches dirty or unmerged ones).

### Testing several branches together

PRs that are green alone can still break `main` together. Before merging
related PRs, check the combination:

```bash
npm run integration-check -- origin/feat/a origin/feat/b
npm run integration-check -- feat/a feat/b --base origin/main --e2e --keep
```

It fetches, merges the branches in order onto the base in a throwaway
worktree (`git merge --no-ff`), prints the files that more than one branch
touched (shared registries such as `architecture.config.mts` or
`capabilities.ts` are flagged, generated files are listed separately), then
runs `type-check:all`, `lint`, `architecture:check`, `capabilities:check`,
`verify:opencollection-types`, `verify:postman-v3-types`, `verify:postman-v21-types` and `test:coverage` on the result (`--e2e` adds
the Electron and web Playwright suites). It prints a PASS/FAIL table with log
paths and exits non-zero on any conflict or failure. It never pushes or
changes your branches. Other options: `--continue-on-conflict`, `--no-fetch`,
`--gates=lint,type-check`.

### Architecture caps

`npm run architecture:check` fails when a file exceeds its line cap, a
ratcheted source pattern exceeds its `max`, an `*_IPC` channel is missing its
main handler or preload exposure (the IPC triple), or a forbidden config key
(`DEV_BYPASS_AUTH` in `wrangler*.json*`) appears. A cap that is looser than the code
is a warning, so you don't need to edit `scripts/architecture.config.mts` when
you shrink a file. `npm run architecture:tighten` lowers every cap to the code
(it never raises one). Run it now and then in its own PR so parallel PRs don't
conflict on the caps.

### Commit Message Format

We follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <description>

[optional body]

[optional footer]
```

**Types:**

- `feat`: New feature
- `fix`: Bug fix
- `docs`: Documentation changes
- `style`: Code style changes (formatting, semicolons, etc.)
- `refactor`: Code refactoring
- `perf`: Performance improvements
- `test`: Adding or updating tests
- `chore`: Maintenance tasks

**Examples:**

```bash
feat(auth): add OAuth 2.0 PKCE support
fix(request): resolve URL encoding issue with special characters
docs(readme): update installation instructions
test(store): add unit tests for collection store
```

## Coding Standards

### TypeScript/React

- **Strict Mode**: All code must pass strict TypeScript checks
- **Functional Components**: Use functional components with hooks
- **Named Exports**: Prefer named exports over default exports
- **Type Safety**: Use proper types, avoid `any`
- **Error Handling**: Handle all errors appropriately
- **Accessibility**: Follow WCAG 2.1 AA guidelines

```typescript
// Good
export function RequestBuilder({ onSubmit }: RequestBuilderProps) {
  const [url, setUrl] = useState<string>('');

  const handleSubmit = useCallback((e: FormEvent) => {
    e.preventDefault();
    onSubmit(url);
  }, [url, onSubmit]);

  return (
    <form onSubmit={handleSubmit} aria-label="Request builder">
      <input
        type="url"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        aria-label="Request URL"
      />
    </form>
  );
}

// Bad
export default function RequestBuilder(props: any) {
  const [url, setUrl] = useState('');
  // Missing proper typing and accessibility
}
```

### State Management

- Use Zustand stores for global state
- Keep state as local as possible
- Use selectors to prevent unnecessary re-renders
- Validate state with Zod schemas

```typescript
// Good - Selective subscription
const url = useRequestStore((state) => state.url);

// Bad - Full store subscription (causes re-renders)
const store = useRequestStore();
```

### CSS/Styling

- Use Tailwind CSS utility classes
- Follow mobile-first responsive design
- Use CSS variables for theming
- Avoid inline styles

```tsx
// Good
<div className="flex flex-col gap-4 p-4 md:flex-row lg:gap-6">
  <Button variant="default" size="sm">
    Submit
  </Button>
</div>

// Bad
<div style={{ display: 'flex', padding: '16px' }}>
  <button style={{ backgroundColor: 'blue' }}>Submit</button>
</div>
```

## Testing Guidelines

### Frontend Testing

We use Vitest with React Testing Library:

```typescript
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { RequestBuilder } from './RequestBuilder';

describe('RequestBuilder', () => {
  it('should update URL on input change', () => {
    render(<RequestBuilder />);

    const input = screen.getByLabelText(/url/i);
    fireEvent.change(input, { target: { value: 'https://api.example.com' } });

    expect(input).toHaveValue('https://api.example.com');
  });

  it('should call onSubmit with request data', () => {
    const mockSubmit = vi.fn();
    render(<RequestBuilder onSubmit={mockSubmit} />);

    // Test implementation
  });
});
```

### Test Organization

```
src/
├── store/
│   └── __tests__/
│       └── useRequestStore.test.ts
├── lib/
│   └── __tests__/
│       └── validations.test.ts
└── components/
    └── __tests__/
        └── RequestBuilder.test.tsx

tests/
├── unit/              # Unit tests
├── integration/       # Integration tests
└── fixtures/          # Test data
```

### Coverage Requirements

- Minimum 80% code coverage for new features
- All critical paths must be tested
- Include unit, integration, and accessibility tests

### Running Tests

```bash
# Run all tests
npm run test

# Run tests in watch mode
npm run test:watch

# Generate coverage report
npm run test:coverage

# Run specific test file
npm run test -- RequestBuilder.test.tsx
```

## Pull Request Process

### Before Submitting

1. **Update your branch** with the latest main:

   ```bash
   git fetch origin
   git rebase origin/main
   ```

   If your PR depends on, or overlaps with, other open PRs, run
   `npm run integration-check -- <their branches> <your branch>`.

2. **Run all validations**:

   ```bash
   npm run validate
   ```

3. **Ensure tests pass**:

   ```bash
   npm run test:run
   ```

4. **Check for type errors**:

   ```bash
   npm run type-check
   ```

5. **Lint your code**:
   ```bash
   npm run lint
   ```

### PR Checklist

- [ ] Code follows project coding standards
- [ ] Tests added/updated for changes
- [ ] Documentation updated if needed
- [ ] No console.log statements left in code
- [ ] No commented-out code
- [ ] Commits follow conventional commit format
- [ ] PR description clearly explains changes
- [ ] Screenshots/videos for UI changes
- [ ] Breaking changes documented

### PR Template

```markdown
## Description

Brief description of changes

## Type of Change

- [ ] Bug fix
- [ ] New feature
- [ ] Breaking change
- [ ] Documentation update

## How Has This Been Tested?

Describe testing approach

## Screenshots (if applicable)

Add screenshots

## Checklist

- [ ] My code follows the style guidelines
- [ ] I have performed a self-review
- [ ] I have commented my code where necessary
- [ ] I have updated documentation
- [ ] My changes generate no new warnings
- [ ] I have added tests
- [ ] All tests pass locally
```

### Review Process

1. Submit PR against `main` branch
2. Automated CI checks must pass
3. A maintainer reviews the PR (the ruleset does not enforce an approval)
4. All conversations must be resolved
5. Merge with `gh pr merge <n> --auto --squash`. The merge lane brings one
   auto-merge PR at a time up to date with `main` so its checks run on top of
   everything merged before it (see [docs/CI_CD.md](docs/CI_CD.md#merging-the-merge-lane)).
   Don't use `--admin`: it skips the required checks and is for emergencies only.

## Adding a dependency

`npm audit` and Dependency Review only know about **published** advisories. A
typosquat, a hijacked maintainer account or a freshly published malicious
version has no advisory yet. The best defence is adding fewer, better-vetted
dependencies. A PR that adds a new **direct** dependency (in any
`package.json`, including `docs-site/`, the workspaces and `.github/tools/*`)
says in its description:

1. **Why.** Why the standard library, an existing dependency or a small amount
   of our own code won't do.
2. **Health check.** Weekly downloads, number of maintainers, age, recent
   ownership changes, whether it has an install script, and whether it
   publishes provenance (`npm view <pkg> --json | jq .dist.attestations`).
3. **Size.** The lockfile diff: how many new transitive packages it brings. A
   large tree for a small feature needs a justification.
4. **Name.** The exact package name matches the one the project's GitHub repo
   and docs link to (typosquats differ by a character or a scope).
5. **Install script.** If it has one, the reasoned `allowScripts` decision
   (`npm install-scripts approve|deny <pkg>`). `npm run lockfile:check` fails
   until there is one.

Rules enforced in CI:

- Every lockfile entry resolves from `https://registry.npmjs.org/` with an
  `integrity` hash: no git URLs, tarball URLs or local paths
  (`npm run lockfile:check`).
- `npm audit signatures` must pass in the release jobs that install
  dependencies (it is not part of PR CI).
- Dependency Review blocks high-severity advisories (runtime and development)
  and disallowed licences, and warns on packages with an OpenSSF Scorecard
  below 3.
- Renovate only auto-merges minor and patch updates, after a five-day cooldown
  that vulnerability fixes skip; majors are always reviewed by hand. The
  strategy is the shared preset that `.github/renovate.json5` extends.

Vendored code under `vendor/` is a dependency too. Each folder records its
upstream source, pinned commit or SHA-256 and licence in `SOURCE.md` + `LICENSE`.
Update it like a bump: review the upstream diff, then update `SOURCE.md` in the
same PR.

Changes to `.github/`, `.claude/` (hooks, skills, agents, settings),
`.agents/`, `AGENTS.md`, `CLAUDE.md` and `skills-lock.json` are reviewed like CI
changes: they run on CI runners or on contributors' machines. Imported skills
must match `skills-lock.json` (`npm run skills:check`).

### Claude Code setup

- **Layered instructions.** The root `AGENTS.md` holds only pointers and
  invariants, and has a byte budget enforced by `tests/agent-docs-parity.test.ts`.
  The main folders (`src/`, `shared/`, `worker/`, `electron/`, `cli/`,
  `extension/`, `docs-site/`) each have a short `AGENTS.md` with that folder's
  type-check and test commands and its gotchas, plus a `CLAUDE.md` that only
  imports it. Claude Code loads them when it works in that folder. Put local
  conventions there, not at the root. `docs/agents/codebase-map.md` lists every
  top-level folder.
- **Symbol navigation (LSP).** `.claude/settings.json` enables the official
  `typescript-lsp` plugin. To use it, install the language server once
  (`npm install -g typescript-language-server typescript`) and the plugin once
  per clone (`claude plugin install typescript-lsp@claude-plugins-official --scope project`).
  It runs in terminal sessions only.
- **Exclusions.** Build output and test reports are denied to the file tools in
  `.claude/settings.json`. To read them for a one-off task, override the rule in
  your untracked `.claude/settings.local.json`.
- **Review cadence.** Every 3 to 6 months, and after each major model release,
  run the harness review in `/triage-maintenance --harness-review` and remove
  rules that only worked around an older model or tool.

## Issue Reporting

### Bug Reports

Include:

- Clear, descriptive title
- Steps to reproduce
- Expected behavior
- Actual behavior
- Environment details (OS, browser, Node version)
- Screenshots/logs if applicable

### Feature Requests

Include:

- Use case description
- Proposed solution
- Alternative solutions considered
- Additional context

### Issue Labels

- `bug` - Something isn't working
- `enhancement` - New feature request
- `documentation` - Documentation improvements
- `good first issue` - Good for newcomers
- `help wanted` - Extra attention needed
- `priority: high` - Critical issues
- `priority: low` - Nice to have

## Additional Resources

- [Architecture Documentation](docs/ARCHITECTURE.md)
- [Operations runbook](docs/RUNBOOK.md) — CI gates, release, signing, rollback, maintainer checklists
- [CI/CD & release pipeline](docs/CI_CD.md)
- [Security Policy](SECURITY.md)
- [Project Roadmap](docs/ROADMAP.md)
- [API Reference](docs/API.md)

## Questions?

Feel free to:

- Open an issue for questions
- Start a discussion
- Reach out to maintainers

Thank you for contributing to Restura! Your efforts help make this project better for everyone.
