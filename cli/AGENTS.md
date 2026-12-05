# cli/

The `restura` CLI runner, an npm workspace with its own vitest config.

- Type-check: `npm -w cli run type-check`
- Tests: `npm -w cli run test`, or `npx vitest run --root cli src/runner`
- Build and smoke test: `npm -w cli run build && npm -w cli run smoke`

Gotchas:
- `cli/src/runner/executors/` is a fourth backend. A request-behaviour fix in the Worker or Electron must land here too, or fail explicitly here.
- Reuse `shared/protocol/` cores and do not fork them. Never print resolved secrets in reporters.
