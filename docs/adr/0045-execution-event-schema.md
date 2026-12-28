# ADR 0045: One Versioned Execution Event Schema

**Status:** Proposed, 2026-12-04. Phase 1 (F1, RS-08) of the V2 improvement plan. Builds on the agent-lab trace model ([ADR 0037](0037-agent-lab-suites-runtime-telemetry.md)); policy events are shaped by [ADR 0046](0046-policy-decision-layer.md). Terms (Execution, Step, Execution event, Outcome, Actor) are defined in `CONTEXT.md`.

**Amended 2026-12-28:** load testing was removed from the app, so the load runner and the `load` execution kind below no longer apply.

## Context

Every kind of Execution reports what happened in its own shape:

| Producer | Shape today | Progress | Cancelled as |
|---|---|---|---|
| CLI runner | `ExecuteOutcome` → `RequestRunResult` → `RunResult` (`cli/src/reporters/types.ts`, JSON `schemaVersion: 1`) | `Reporter` callbacks | `interrupted` |
| App collection runner | `CollectionRequestResult` → `CollectionRunResult` (`src/features/collections/lib/collectionRunner.ts`), persisted, max 50 runs / 20 MB evidence | cumulative `RunProgress` snapshot | `aborted` |
| OWS workflows | `OwsExecutionStep` → `OwsExecutionResult` (`shared/ows/executor.ts`) | `onStep` | `stopped` |
| Agent runs | `TraceEvent`, discriminated on `type`, with `{id, traceId, sequence, timestamp}` (`shared/agent-lab/schema.ts:350`) | event list | `cancelled` |
| AI Lab RunEngine | `RunJobSnapshot` (`src/features/ai-lab/run-engine/types.ts`) | `reportProgress(n)` | `cancelled` |
| Load runner | `LoadProgress` / `LoadStats` | cumulative snapshot | signal only |

There is no shared envelope, no stable Step identity and no correlation between producers. Three things touch OpenTelemetry, and only for Agent runs:
- the JSON mapper `telemetryTraceToOtlp` (removed 2026-12-28, nothing called it);
- an OTel SDK + Langfuse emitter in Electron (`electron/main/lifecycle/agent-telemetry.ts`);
- an OTel SDK emitter in the CLI (`cli/src/runner/agentTelemetry.ts`), which has already drifted (it sets no `error.type`).

No GenAI semantic-convention version is pinned.

Phase 1 needs one stream that several consumers read without one adapter per producer:
- cross-backend conformance fixtures
- policy audit (ADR 0046)
- a unified timeline (#971)
- execution-wide OTLP

## Decision

Add `shared/execution/events.ts`: a Zod-validated discriminated union, `ExecutionEvent`, discriminated on `kind`.

### Envelope

`{ schemaVersion: 1, kind, executionId, seq, ts, traceId, spanId, parentSpanId?, stepId? }`

- **`seq`** has a single owner: the loop that owns the Execution (the CLI runner, the app runner, the OWS executor, AgentRunner). Events produced elsewhere are handed to the owner, which assigns `seq` on arrival. Examples are stream frames received in Electron main and policy decisions made by the MCP runtime. `seq` is strictly increasing per Execution.
- **`traceId`** is 32 hex characters, random per Execution. **`spanId`** is deterministic: the first 16 hex of SHA-256 over `(executionId, stepPath, loopIndices[], occurrence, attempt)`. The parts mean:
  - `occurrence` counts repeat visits within one iteration (`setNextRequest` jumps, `sequencer.ts:176`);
  - `loopIndices` covers nested OWS `for` loops;
  - `attempt` counts retries.

  A retry is a new Step with `attempt > 0`. The CLI retries (`withRetry`) and the app runner does not; that difference is declared in `capabilities.ts`, not normalised away.
- **Cancellation is total.** Before `execution.finished`, every `step.started` has a `step.finished`. On cancel, the owner emits a synthetic `step.finished{outcome: 'cancelled'}` for any open Step. File sinks (JSONL) flush on SIGINT/SIGTERM before exit.

### Kinds

These are additive; a new kind or optional field does not bump `schemaVersion`.

- **`execution.started`**: `{executionKind, source, actor, name}`.
  - `executionKind`: `send | collection | workflow | agent-trial | eval | arena | load`.
  - `source`: `app | cli | mcp-control | ai-lab | assistant`.
  - `actor`: the ADR 0046 Actor kind.
- **`execution.finished`**: `{outcome}`.
- **`step.started` / `step.finished`**: `{name, protocol?, path?, iteration?, attempt?}` / `{outcome, durationMs}`.
- **`exchange`**: `{method?, urlTemplate, status?, durationMs, sizeBytes, evidence?}`.
- **`message`**: `{direction: 'in' | 'out', sizeBytes, event?}`. At most **1,000** per Step by default; after that a single `message.summary{count, bytes, dropped}` closes the Step. This keeps Kafka/MQTT/WebSocket Executions inside the existing persisted-run quota.
- **`assertion`**: `{name, passed, error?}`.
- **`contract`**: `{status, operationId?, violationCount}`.
- **`policy.decision`** and **`approval.requested` / `approval.resolved`**: shapes owned by ADR 0046.
- **Agent kinds**: `model.requested | model.completed | model.failed | tool.requested | tool.completed | tool.failed | context.retrieved | handoff`.

### Outcome

The shared vocabulary is `passed | failed | error | cancelled | skipped`. The producers' current meanings differ, so each mapper follows this table and conformance compares the mapped values:

| Producer value | Outcome |
|---|---|
| CLI `passed` (incl. script-`skipped`, which `RunResult` counts as passed) | `passed`, or `skipped` for the skipped row |
| CLI `notSent` (counted as `errored` today) | `error` |
| CLI `interrupted` | `cancelled` |
| App `success` / `failed` / `skipped` | `passed` / `failed` / `skipped` |
| App run `completed` (may contain failures) | `failed` if any Step failed or errored, else `passed` |
| App run `aborted` | `cancelled` |
| OWS `success` / `failed` / `skipped` / `stopped` | `passed` / `failed` / `skipped` / `cancelled` |
| OWS timeout (`OwsTimeoutError`, reported as `failed`) | `error` |
| Agent `run.completed` `passed` / `failed` / `error` / `cancelled` | same |

### What events may carry

Events are metadata. The rules are enforced by schema tests:

- **`urlTemplate`** is the saved template after `redactUrlCredentialsForStorage` (`shared/collections/postman/text-redaction.ts`): literal userinfo and credential-named query values removed, `{{var}}` references kept. It is never the resolved URL.
- **`name` and `error`** pass through `redactDiagnosticText`.
- **`evidence`** is the app's existing `ResponseEvidence` (`shared/collection-run/evidence.ts`). It may hold a redacted body excerpt under the `failures` / `all` retention modes, and it stays in local persistence; it is never exported. The CLI has no evidence today; it gains it, or leaves it absent. That difference is declared, not hidden.
- **Content** stays in the in-process stream and local agent reports only: model input, tool arguments and outputs, and stream frame payloads. Content-bearing fields live in a separate optional `content` member, so they can be stripped wholesale. Agent replay reads `content` locally.
- **Export.** Everything that leaves the machine goes through `projectForExport(event)`: OTLP, CLI files and anything uploaded. It drops `content`, `evidence`, `urlTemplate` and `error` text. That keeps the ADR 0037 §8 promise (no URLs, no error text, no arguments), now for every Execution kind.

### Agent-lab traces are mapped, not reused

`fromAgentTrace` maps `type → kind`, `sequence → seq`, `timestamp → ts` and `run.started/completed → execution.started/finished`. It mints an OTel-format `traceId` (agent trace ids are free-form strings up to 200 characters) and derives span ids. Agent-lab's `policy.decision{subject, decision, reason}` is emitted *after* approval (`runner.ts:537-543`), so it maps to `approval.resolved`. The ADR 0046 `policy.decision` is the pre-approval effect. The mapping loses `subject`, and the stored `TraceEvent` format is unchanged.

### Result types stay primary in Phase 1

Producers keep returning `RunResult` v1, `CollectionRunResult` and `OwsExecutionResult`. These carry content the events deliberately do not: the CLI `LoadedRequest`, `responseHeaders`, `setCookies`, `consoleLogs`, stream data, and OWS `variables` / `output`. A shared `foldRun(events)` reproduces only the **metadata** fields: outcomes, counts, durations, assertions and contract status. It is used as a test oracle that each producer's events agree with its result, not as the source of those results.

### Phase 1 scope

1. The schema, the outcome table, `projectForExport` and `foldRun`, with tests.
2. Mappers and `emit` in the CLI runner, the app collection runner and the OWS executor, plus `fromAgentTrace`.
3. CLI `--reporter events` (JSONL of exported events).
4. **Conformance fixtures.** Parity bugs live in the per-send executors, not in the runner: the app runner is the same renderer code on web, self-host and desktop. So fixtures compare the `exchange` / `step.finished` events each send path produces for the same request, through the Worker, the self-host Node app, Electron IPC and the CLI executors, and compare runner sequences between the app runner and the CLI.

**Deferred:**
- replacing the OTel SDK / Langfuse emitters (they can share an attribute mapper first);
- step-aware `{{$traceparent}}`, which changes the zero-argument dynamic-variable API in every backend;
- an IPC event transport;
- RunEngine job progress and the load runner, which are not Step-shaped. Agent trials that RunEngine schedules are in scope through AgentRunner.

Request headers are unchanged. The app's gRPC client keeps auto-injecting a random `traceparent` and the CLI keeps not doing so; that existing difference is recorded in `capabilities.ts`.

## Considered Options

- **OpenTelemetry spans as the internal model.** Rejected:
  - assertions, contract results, approvals and per-frame facts fit spans poorly;
  - the SDK is heavy for the renderer and the Worker;
  - semantic-convention churn would reach our core types.

  OTLP stays an export.
- **Extend `RunResult` and make the other producers return it.** Rejected. It is a final snapshot, CLI-shaped, and cannot stream, so it cannot show a live timeline or a cancellation mid-run.
- **Keep per-producer shapes and adapt at each consumer.** Rejected: N × M adapters, and the three agent OTel paths show how that drifts.
- **Make the event stream authoritative now, with results computed only as folds.** Rejected for Phase 1. It would force content into events or drop fields that the CLI JSON v1 and persisted runs carry today.

## Consequences

- A ratchet in `scripts/architecture.config.mts`: a new Execution producer must emit `ExecutionEvent`s, and the allowlist of non-emitting producers (RunEngine progress, the load runner) only shrinks.
- Schema evolution follows the CLI JSON rule. Additive changes keep version 1. A renamed or removed field or kind bumps `schemaVersion`, and the change lands with fold, projection and outcome-table tests.
- CLI `RunResult` JSON keeps `schemaVersion: 1`; the event stream is a new output.
- Cost: every producer must keep `seq`, span derivation and cancellation closure correct. Those are the parts the conformance fixtures check first.
