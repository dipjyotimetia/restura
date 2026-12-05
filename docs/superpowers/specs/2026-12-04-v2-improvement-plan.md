# Restura V2 — what can be accomplished, and in what order

Date: 2026-12-04 · Base: `main` @ `01277b4` (v1.19.0)
Input: the external "Architectural & AI-native product review" (RS-01…RS-33).

This plan uses the review's spec IDs, but it starts from the code as it is,
not from the review's description of it. Every claim was checked against the
repository first (§1). Work is sliced into PR-sized steps, and each step
names the backends it touches, because parity is the #1 bug class
(AGENTS.md).

---

## 1. Reality check: the review against the code

| Review claim | Verified state | Consequence for the plan |
|---|---|---|
| AI request URL goes to the model as-is | **True.** `src/features/ai/lib/promptBuilder.ts:78-83` sends it. Only env values of 8+ chars are replaced (`:52-70`). ADR 0010 amendment / #977. The backend guard `shared/protocol/ai/ai-proxy.ts:62-78` *refuses* a URL with `token=…` rather than sanitising it. | Quick win: AI Lab already has `redactToolUrl` (`src/features/ai-lab/lib/agentTools.ts:17-30`). Move it to shared and reuse it. |
| No field-level / PII masking | **True.** `shared/protocol/ai/redaction.ts` is a header denylist plus regexes plus env values. | P0 item. |
| No prompt-injection fencing | **True.** Response bodies go in plain `<CONTEXT>` lines (`promptBuilder.ts:101-105`). Agent tool results are only truncated (`shared/agent-lab/runner.ts:566-570`). | P0 quick win. |
| No preview of the outgoing context, no per-provider policy | **True** for the assistant. `effectiveRawMode` (`redaction.ts:133-143`) is used only by AI Lab. | P0 item. |
| Approval bound to exact arguments | **Only in the MCP control server** (fingerprints, `src/features/mcp-server/lib/runtime.ts:114-115,249-258`). AI Lab's `evaluateToolPolicy` decides on class alone. | Fold into the policy work. |
| No single policy module | **True.** About 20 separate policy/guard modules (agent-lab, mcp-server, electron/main/security, shared/protocol). `shared/agent-lab/policy.ts:1-2` says so itself. | RS-04, done as a *decision* layer over the existing *enforcers*, not a rewrite. |
| MCP control server forwards to the renderer | **True** (`electron/main/handlers/mcp-control-handler.ts` → `ToolCallBridge`). | RS-11 is phase 2 and depends on the execution kernel. |
| Many execution paths, no common contract | **True.** No shared event type: `TraceEvent`, `RunJobSnapshot`, `ExecuteOutcome` and `OwsExecutionResult` all differ. RunEngine and AgentRunner don't use `shared/protocol`. | RS-08 (events) before RS-02 (engine). |
| CLI runs only HTTP/gRPC/SSE/MCP | **True.** `cli/src/runner/executors/dispatch.ts:21-30`. GraphQL runs as HTTP. WS/Socket.IO/Kafka/MQTT are skipped with a stderr notice. **The WS executor exists but is never routed** (#881). CLI JSON has **no schema version**. | Quick win. |
| Contract validator never called | **True.** `src/features/contracts/lib/validator.ts` is imported only by its test. It already depends only on `@shared/protocol/json-schema-check`, so it can move to `shared/` (no Ajv-ban problem). | Quick win, high value. |
| OTel only on agent runs | **True.** Spans come only from `electron/main/lifecycle/agent-telemetry.ts` and `cli/src/runner/agentTelemetry.ts`. HTTP only gets `traceparent`. | RS-16 rides on RS-08. |
| Workflows are HTTP-only | **True.** `shared/ows/workflow-profile.ts:234-240`. No Arazzo. AsyncAPI is a "(future)" placeholder. | RS-13/14 later. |
| "Data durability 5.5/10" | **Partly outdated.** A migration framework (`createPersistedStore` with quarantine), corrupt-file rotation (`resilient-store.ts`), atomic key and collection writes, a fail-closed key (ADR 0044) and a JSON backup/restore (Settings → Data) all exist. **Gaps:** the backup is plaintext with no integrity check or preview. Six stores have no `migrate` (workflow, cookies, ai-chat, eval-runs, arena, file-collection). Workflows, suites, datasets and global envs are not files. | RS-05/06 shrink to targeted fixes. |
| Self-host is stateless | **True** (`docs/SELF_HOSTING.md:84-86`). | Team mode conflicts with ROADMAP's "probably not doing". Deferred pending a product decision (§6). |
| Mock server / load runner basic | **True.** Mocks are static routes, HTTP-only (#913). Load testing is iterations × concurrency only, with no arrival rate or thresholds. | Phase 3. |

Open issues the review didn't mention, which belong in the P0 band:
#924 (history stores raw unredacted requests), #928 (WS/SSE/MCP auth persisted
in plaintext), #1065 (export redaction gap), #894 (auth silently dropped for
some protocols), and the supply-chain epic #1283 (mostly repo settings, runs in
parallel).

---

## 2. Guiding constraints

1. **Consolidate, don't expand.** No new protocols until phase 3.
2. **Strangler, not rewrite.** New contracts wrap existing executors through
   adapters. No package moves until boundaries are stable. `architecture:check`
   zones get a new `shared/execution`, `shared/policy` and `shared/context`
   folder; no `packages/` reorg.
3. **Every step lands in every backend or declares the gap** in
   `src/lib/shared/capabilities.ts`, with a `capabilities:check` diff.
4. **Each new invariant gets a ratchet** in `scripts/architecture.config.mts`
   in the PR that introduces it.
5. **Stay inside product principles:** local-first, no accounts, no cloud
   sync. Anything that crosses them is listed in §6 for a decision.

---

## 3. Phase 0 — quick wins (weeks 1–3, ~10 independent PRs)

Each item stands alone. They can run in parallel as worktree PRs
(`batch-ship`).

| # | Spec | Change | Backends | Acceptance |
|---|---|---|---|---|
| Q1 | RS-07 | Move `redactToolUrl` to `shared/protocol/ai/url-redaction.ts`. It strips userinfo and fragment, masks every query value, and optionally masks path segments that look like IDs or tokens. Apply it in `promptBuilder.renderContext` and AI Lab. Close #977 and update the ADR 0010 amendment. | Electron (assistant), AI Lab, CLI agent tools | Fixture: signed S3 URL, `user:pass@`, `#access_token=`. None reaches the provider payload. |
| Q2 | RS-07 | Untrusted-content fencing: a shared `fenceUntrusted(kind, text)` wraps response bodies, MCP results and agent tool outputs in nonce-tagged delimiters, and system prompts declare fenced content as data. Apply it in the assistant, `shared/agent-lab/runner.ts` and the CLI agent. | renderer, Electron, CLI | Unit tests. An eval case in `evals/` with an injection payload in a response body. |
| Q3 | RS-10 | Move `validator.ts` (and `operationMatcher`) to `shared/contracts/`. Read `contractRef` at send in `requestExecutor` and show the result in the response pane (a "Contract" tab). | renderer (web + desktop + self-host) | A response that violates the schema shows violations; a conforming one shows a pass. |
| Q4 | RS-10 | Contract results in the app collection runner and the CLI (`--contract` on by default when a spec is attached; JUnit failure, JSON field). | renderer runner, CLI | Same fixture fails in both with the same violation paths. |
| Q5 | RS-09 | Route the existing WebSocket executor in the CLI dispatcher (#881). Report skipped presets as `skipped` with a reason in JSON/JUnit (not just stderr). Add `--fail-on-skip`. | CLI | The OC WS item runs against echo. Skips show in reports. |
| Q6 | RS-08 / RS-31 | Add `schemaVersion` to the CLI JSON reporter and publish its JSON Schema under `docs/cli/`. Document exit codes in one table. | CLI | A schema test pins the shape. |
| Q7 | RS-06 | Encrypted, verifiable backup: an optional passphrase (WebCrypto AES-GCM + PBKDF2), a SHA-256 manifest per store, and a **restore preview** (counts per store, version and migration path) before `importDexieData`. **Verify first** whether the export covers desktop's encrypted-store data; if not, add an Electron IPC export. | web, self-host, Electron | Round-trip, wrong-passphrase, truncated-file and older-version restore tests. |
| Q8 | RS-05 | Move the six persisted stores without `migrate` onto `createPersistedStore`. Ratchet: ban a bare `persist(` outside the factory. | renderer | `architecture:check` enforces it. Persistence e2e passes. |
| Q9 | RS-07 | Fix #924 (redact history at write) and #928 (move WS/SSE/MCP auth to SecretRef/encrypted fields). | renderer, Electron | Regression tests. No plaintext in exported backup (scan test). |
| Q10 | — | Close #1065 (export redaction). Triage the #852 cross-cutting P0s still open after the 12-03 audit and close what's already fixed. | import/export | Issue list reconciled. |

**Exit criterion for phase 0:** the AI disclosure gaps the review lists are
closed or tracked, contract validation runs on send / in runs / in CI, and
backups are restorable with a preview.

---

## 4. Phase 1 — foundations (weeks 4–9)

### F1 · Execution event schema (RS-08) — *the keystone*

`shared/execution/events.ts`: a versioned discriminated union. The events are
`run.started`, `step.started`, `exchange` (request/response metadata),
`message` (stream frame), `assertion`, `contract`, `policy.decision`,
`step.finished` and `run.finished`. Each carries `runId`, `stepId`,
`traceId`/`spanId` and a timestamp. Payloads are by reference, with
metadata-only defaults.

- Write **mappers** from the existing shapes: CLI `ExecuteOutcome`, the app
  collection runner, `OwsExecutionResult` and agent-lab `TraceEvent`. Leave the
  producers as they are.
- The CLI JSON reporter v2 is the serialised event stream (Q6 bumps the
  version).
- Ratchet: new run-producing code must emit `ExecutionEvent`.

### F2 · Execution-wide OTLP (RS-16, step 1)

One `events → spans` mapper in `shared/execution/otel.ts`, used by
`electron/main/lifecycle/agent-telemetry.ts` and `cli/src/runner/agentTelemetry.ts`.
It extends both to collection and workflow runs. GenAI semconv is pinned.
Opt-in and metadata-only, like today.

### F3 · Cross-backend conformance fixtures (RS-09)

`tests/conformance/`: collection fixtures plus the expected **event sequence**
(F1). They run against the renderer collection runner (vitest + echo-local),
the CLI, and Electron main where it executes. Deliberate differences come from
`capabilities.ts`, not from skip lists. This becomes the parity gate in
`validate`.

### F4 · Policy decision layer (RS-04)

`shared/policy/`: `decide(request: PolicyRequest): PolicyDecision`.
- `PolicyRequest` holds actor (human / assistant / agent-suite / mcp-client / ci),
  operation class (read / write / publish / consume / delete / execute),
  destination, environment tag, data class and the exact argument fingerprint.
- `PolicyDecision` is allow, deny or require-approval, with scope and expiry.

Existing guards (SSRF, DNS, broker, stdio consent) stay as **enforcers**. Only
*decisions* move. Adopt it in order:
1. agent-lab `evaluateToolPolicy`, adding argument-fingerprint binding (taken
   from the MCP control runtime)
2. the MCP control server runtime
3. the assistant proposals

Every decision emits a `policy.decision` event (F1).

Ratchets:
- every agent/MCP tool declares a permission class
- tool annotations can only tighten, never loosen (already true in
  `shared/agent-lab/tools.ts:39-48`; make it a test)

### F5 · AI context pipeline (RS-07, complete)

`shared/context/`: parse → classify → sanitise → apply provider policy → fence
→ manifest.
- Per-provider disclosure modes: `metadata-only` / `redacted` / `full`. The
  default for external providers is `redacted`. An organisation setting can
  force `metadata-only`.
- JSON-Pointer field masks per collection (stored in `x-restura-ai`), plus
  opt-in PII detectors (email, PAN-like, IBAN, phone).
- A **context preview drawer** in the assistant shows the exact sanitised
  payload and the manifest of where each item came from.
- An adversarial leak fixture suite in `evals/`. The target is zero detected
  leaks, documented as a regression bar, not a guarantee.

### F6 · Git-native workspace assets (RS-05)

Persist workflows (OWS YAML), agent suites and AI Lab datasets (JSONL) as files
inside file-backed collection directories, through the existing
`shared/opencollection/node/fs-writer.ts` staging/rollback. Store state becomes
an index or cache for them. Web keeps IndexedDB plus the export path.

---

## 5. Phase 2 — consolidation (weeks 10–16)

### E1 · `ExecutionEngine` vertical slice (RS-02 / RS-03)

The interface from the review (`capabilities / validate / execute →
AsyncIterable<ExecutionEvent> / cancel`), in `shared/execution/`.

- Slice 1: HTTP + GraphQL + gRPC unary + SSE + MCP, with the CLI executors and
  the app collection runner both driven through it. The existing executors
  become `ProtocolAdapter`s.
- Slice 2: stream adapters (WebSocket, then Kafka/MQTT on desktop) with
  `publish/consume/correlate` capabilities.
- `ExecutionPlan` (immutable, secret-free, refs resolved at execute) is
  introduced here, compiled from a collection run first.

### E2 · OWS on the engine (RS-14)

Lift the HTTP-only gate in `workflow-profile.ts` per adapter as each one
reaches the engine. Add a bounded `await-message` step (topic/subject plus a
correlation expression, a timeout, and a negative "must not arrive" form) for
Kafka/MQTT on desktop, and for the CLI once the CLI gains those adapters.

### E3 · Headless MCP, read side (RS-11, step 1)

In Electron main, application services read file-backed collections and
environments directly (`collection-manager.ts`), so MCP *read* tools work
without a renderer. Sends stay renderer-forwarded until E1 runs in main.
Then move `send_request` / `run_collection` behind the engine in main, with
approval still in-app.

### E4 · Stream assertions + timeline (RS-15, #936 / #971)

The QuickJS stream-event context already exists in the CLI. Bring it to the
app. Build the timeline UI on the F1 events, not per protocol.

---

## 6. Phase 3 — differentiation (months 4–6), pick by demand

- **RS-13 Arazzo:** import/export mapped to the OWS subset, with a fidelity
  report for constructs that don't map. One engine, not two.
- **RS-12 AsyncAPI:** import channels/messages into Kafka/MQTT presets and
  validate consumed messages (reusing the shared contract validator).
- **RS-20 MCP quality:** conformance report across protocol eras (#911),
  annotation-honesty and task-completion suite (#1052), `mcp.json` import (#906),
  MCP items in collections/CI (#901).
- **RS-24 Stateful mocks:** scenarios, sequence-based responses, fault injection
  (latency, 5xx, gRPC status), contract-generated mocks. Beyond HTTP (#913).
- **RS-25 Load:** arrival-rate and ramp profiles, thresholds/SLO exit codes,
  k6 export for the representable subset.
- **RS-21/22 Agent quality:** versioned baselines, repeated-trial confidence
  intervals, cost-per-success, a trace-informed "forbidden action occurred"
  scorer (needs F1+F4 events).
- **RS-31 SDK + skills:** publish the CLI event schema and a thin TS SDK over
  the engine. Ship agent skills that call the CLI/MCP.
- **RS-33 Showcase:** a banking reference workspace (HTTP → gRPC → Kafka →
  ledger check) as the README demo. This also fixes the README screenshot TODO.

### Needs a product decision before any work

These conflict with ROADMAP's "probably not doing" section or carry high cost:

- **RS-29 Team workspace / OIDC / server-side storage.** The roadmap explicitly
  rejects SSO and shared workspaces. A middle ground is server-side *run
  history/audit* for self-host, with no accounts.
- **RS-27 Temporal, RS-28 remote workers.** Only after E1 exists, and only for
  scheduled or long-running runs.
- **RS-17 Knowledge graph, RS-30 knowledge-factory integration.** Start from F1
  events plus FTS in an existing store. No new database.
- **SQLite on desktop:** a native module adds build and signing cost. Revisit
  only if F6 plus IndexedDB/encrypted-store limits are hit with measurements.
- **RS-26 new messaging protocols** (Pub/Sub, NATS, AMQP): after E1 slice 2
  proves the stream adapter contract.
- **Package reorg** (`packages/*`): not planned. Zones in
  `architecture.config.mts` already give the boundaries.

---

## 7. Dependency order

```
Q1,Q2 ──► F5 (context pipeline)
Q3 ──► Q4 ──► F3
Q5,Q6 ──► F1 (events) ──► F2 (OTLP), F3 (conformance), F4 (policy events)
F1 + F4 ──► E1 (engine) ──► E2 (OWS multi-protocol) ──► RS-13 Arazzo
                         └► E3 (headless MCP) ; E4 (timeline)
Q7,Q8 ──► F6 (git-native assets)
```

## 8. Success measures (tracked, not promised)

- Every row in `capabilities.ts` that claims CLI support is backed by a
  conformance fixture (F3).
- Leak fixture suite: 0 detected leaks across providers × disclosure modes (F5).
- Contract validation runs in 3 places with identical violation output (Q3/Q4).
- Backup restore suite: all scenarios pass, with no automatic destructive reset
  (Q7).
- No run-producing path outside `ExecutionEvent` (ratchet count → 0).
- Policy: every tool call yields a `policy.decision` event, and the security
  regression suite has 0 unauthorised operations.

## 9. Suggested first sprint

Q1, Q2, Q3, Q5, Q6 and Q8 in parallel (independent files). Q7 and Q9 next,
since they touch persistence and are reviewed with `restura-security-auditor`.
Then write ADRs for F1 (event schema) and F4 (policy decision layer) before
coding them. Both change architecture and need an ADR under `docs/adr/`.
