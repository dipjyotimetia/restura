# ADR 0015: QuickJS WASM Script Sandbox

**Status:** Accepted, 2026-03-18

## Context

Pre-request and test scripts are user-authored JavaScript that also travels inside shared collections — so a script you import from someone else runs on your machine. Running it on the renderer's main thread (or via `eval`/`Function`) would give it the DOM, the network, and the user's storage. [ADR 0004](./0004-security-hardening.md) removed an earlier source-level regex blocklist of "dangerous patterns" because a blocklist is not a security boundary — it's trivially bypassed and gives false confidence. That left the question: what _is_ the boundary?

## Decision

Execute all user scripts inside a **QuickJS WASM sandbox** (`shared/scripts/script-executor.ts`; the renderer path is a compatibility re-export). The VM has no DOM, no filesystem, and no ambient network — capabilities are granted only through an explicit host API (`rs.*`, with a Postman-compatible `pm.*` alias), and the VM is memory- and execution-time-capped. Anything the script can reach (e.g. `rs.sendRequest`, which is itself SSRF-guarded; `rs.vault`, desktop-only) is a deliberately exposed, audited capability rather than an ambient one.

The sandbox — not source inspection — is the security boundary.

### Where the sandbox runs (amended 2026-12-24)

In the app (desktop, web, self-host) the same `ScriptExecutor` runs inside a **Web Worker** (`src/features/scripts/lib/worker/`), never on the window's own thread. QuickJS is synchronous, so a `while (true) {}` there used to freeze the whole window for its 5 s limit, and even honest scripts and the first library load made it stutter. This covers pre-request and test scripts, response variables, message assertions and AI Lab script scorers.

- **One script per worker.** The only way to stop a busy worker is to terminate it, and that must not take another script with it. A small pool reuses workers and starts another only while a script is computing or waiting on the network. Message assertions keep one worker per connection.
- **Limits.** The sandbox still enforces its own time and memory limits. The window adds one more: a worker that stops answering (a huge native call the interrupt handler never sees) is terminated after 12 s. Cancel and Stop terminate the worker at once.
- **Host calls stay in the window.** `sendRequest`, the vault and the judge are messages to the window, which keeps the permission checks and the SSRF-guarded send path. Once a script is over or stopped its late messages are ignored and its open sub-requests are aborted.
- **Cookies.** `pm.cookies` is synchronous, which a message cannot be (blocking on `SharedArrayBuffer` needs cross-origin isolation, which the web build does not have). The worker reads a copy holding only the cookies that script may see; each write goes to the window, which checks it again before it touches the jar. Every host reply carries a fresh copy.
- **No fallback.** If a worker cannot start, the script fails with an error that says so. Running it in the window instead would quietly bring the freeze back. `ScriptPhaseHost.run` is required, so a host has to choose where scripts run.
- **CLI and Node** keep the sandbox in process: there is no window to freeze, and Ctrl+C ends the process.

## Consequences

**Positive**

- A malicious or buggy script can't touch the DOM, the filesystem, the network (except through guarded host APIs), or escape its memory/time budget.
- Imported collections are safe to run; the boundary holds regardless of what the script source looks like.
- Postman `pm.*` compatibility is provided over the same controlled surface, easing migration.

**Negative**

- QuickJS WASM adds bundle weight and a marshalling cost between the VM and the host.
- A worker costs about 20 MB while it lives. Spare ones are closed after 30 s and the last one is kept.
- Every capability scripts need (cookies, sub-requests, vault, visualizer) must be explicitly bridged into the VM; there is no "just use the browser API" shortcut.
- The CLI now bundles the same sandbox (`quickjs-emscripten`) and runs pre-request/test scripts, but does not wire the `sendRequest`/`cookies`/`vault` host bridges (no persistent cookie jar or OS keychain in a CI process) — those calls reject cleanly rather than hanging (noted in [ADR 0005](./0005-cli-runner.md)).

## References

- Code: `shared/scripts/script-executor.ts`, `shared/scripts/run-script.ts`, `src/features/scripts/lib/worker/`
- Docs: docs-site `/guides/scripts/`, `/reference/postman-compat/`
- Related: [ADR 0004 (security hardening)](./0004-security-hardening.md), [ADR 0005 (CLI runner)](./0005-cli-runner.md)
