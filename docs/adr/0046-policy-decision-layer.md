# ADR 0046: A Shared Policy Decision Layer Above the Existing Enforcers

**Status:** Proposed, 2026-12-04. Phase 1 (F4, RS-04) of the V2 improvement plan. Refines [ADR 0037](0037-agent-lab-suites-runtime-telemetry.md) and [ADR 0041](0041-mcp-control-server.md); events follow [ADR 0045](0045-execution-event-schema.md). Terms (Actor, Policy decision, Approval, Protected environment) are defined in `CONTEXT.md`.

## Context

Whether a non-human Actor's action may proceed is decided separately on each surface:

| Surface | Decision today | Inputs | Outcomes | Approval bound to |
|---|---|---|---|---|
| Agent runs (desktop + CLI) | `evaluateToolPolicy` (`shared/agent-lab/policy.ts`) | profile + permission class | allowed / approval-required (no deny) | nothing beyond the class |
| CLI agent tools | allowlists in `cli/src/runner/agentTools.ts` + runtime manifest | method, scripts, manifest `readOnly`, MCP hints | tool exposed or refused when the run starts | n/a |
| MCP control server | consent predicates (`shared/mcp-server/consent.ts`) + `needsApproval(tier, mode)` (`src/features/mcp-server/lib/runtime.ts`) | tier, consent level, approval mode, per-environment execute opt-in | refused / ask / run | the **target state**: the whole collection, or `[collection, environment, parent, globals]` for sends (`executeTools.ts:87-93`), compared in-process at use |
| AI assistant | every proposal waits for Apply (`src/features/ai/agent/`) | none | always ask | the proposal shown |
| MCP stdio launch | HMAC-keyed consent (`electron/main/security/mcp-stdio-consent.ts`) | canonical command line | always / once / denied | the HMAC of the launch |

Other facts:
- **Actor:** no surface models one. The MCP client name is display-only.
- **Environments:** none is marked; "production" is only a colour derived from the name (`envColor.ts`).
- **Hosts:** there are no host rules.
- **Hints:** MCP hints can lower a tool to `network` when a server declares both `readOnlyHint` and `openWorldHint` (`shared/agent-lab/tools.ts:46`).
- **Audit:** one in-memory MCP log of 200 entries, agent trace events, and nothing for the assistant.

A rule that should hold everywhere has to be written per surface, and it drifts. Examples:
- "agents cannot do X without approval";
- "every decision is audited";
- "an Approval is used once".

The enforcers are separate and stay as they are: the SSRF/DNS guard, the broker guards, `execution-policy.ts`, `policy-transport.ts` and `mcp-stdio-policy.ts`. They fail closed in the Backend that sends.

## Decision

Add `shared/policy/` with three parts.

1. **`decide(request, rules): PolicyDecision`** is pure and synchronous: no clock, no crypto, no I/O. It takes an already-built `PolicyRequest`:
   - `actor`: `{kind: 'person' | 'assistant' | 'agent' | 'mcp-client', host: 'desktop' | 'web' | 'cli', label?}`. The `label` is display-only.
   - `action`: a `PermissionClass` plus the surface's own tier.
   - `target`: `{kind, id}`.
   - `environment?`: `{id, protected}`.

   It returns `{effect: 'allow' | 'deny' | 'require-approval', ruleId, reason}`.
2. **`approvals.ts`**: the Approval ledger. It holds the async, stateful parts that `decide()` must not:
   - the fingerprint;
   - a single-use nonce;
   - the surface's timeout (5 min for MCP);
   - re-checking at the moment of use.
3. **Rule builders.** They translate the settings that exist today into `PolicyRules`: the agent-lab `PolicyProfile`, MCP consent plus approval mode, and the CLI runtime manifest. Phase 1 adds no user-facing policy settings. Characterization tests pin that each surface's current outcome is reproduced before its call site switches over.

### Fingerprint

The fingerprint is HMAC-SHA-256, keyed by a per-install key, over RFC 8785 (JCS) JSON of `{actorKind, action, target, targetSnapshot, arguments}`.
- **`targetSnapshot`** is whatever the surface binds today. For MCP sends that is the collection, the environment chain and the globals, so a changed `baseUrl` or token still invalidates an open card. A first-class revision counter can replace it later.
- **Values that are not plain JSON fail closed:** `undefined` inside objects, `Map`, `Set`, `Date`, `bigint`, `NaN`, cycles, and anything with `toJSON`. The action is denied with `ruleId: 'fingerprint-unrepresentable'`.
- **The key never leaves the machine, and exported events carry no fingerprint.** A raw hash of arguments would be an offline guessing oracle for low-entropy values.

### Invariants

Each invariant is enforced by a test or a ratchet:

1. **Guard rail, not boundary.** `decide()` and Approvals protect against a misbehaving or prompt-injected agent. They are not a boundary against a compromised renderer: a compromised renderer can approve its own cards. The boundary remains the enforcers in Electron main, the Worker and the Node app, plus the renderer hardening of ADR 0004 and ADR 0026. An `allow` never bypasses an enforcer.
2. **Untrusted metadata only tightens.** Tool annotations, descriptions, responses, model-generated arguments and self-reported names can only move an action to a stricter class.
   - This **changes one current behaviour**: `readOnlyHint + openWorldHint` will map to `mutation`, not `network`, unless the user or the operator's manifest marks the tool read-only.
   - Classes declared in first-party code (QuickJS sandbox `read`, process sandboxes `process`) and by the operator's CLI manifest are trusted sources.
3. **Explicit rules, default deny.** Every `allow` comes from a named rule, for example `agent.read.auto` (reproduces today's "read is always allowed") or `profile.autoApprove`. A combination no rule matches is `deny`, and `require-approval` with no approver available is also `deny`, which the agent runner already does. Because invariant 3 is only as strong as the classification behind it, invariant 2 is what keeps `read` honest.
4. **An Approval is exact, single-use and expiring.** The fingerprint is recomputed at use, consumed once, and lapses with the surface's timeout. One Approval of `run_collection` covers that run as previewed (its sends and its environment), not later runs.
5. **Every decision is an event.**
   - `policy.decision{effect, ruleId, actorKind, permissionClass, targetKind}` is emitted before approval.
   - `approval.requested` and `approval.resolved{decision, approvedBy: 'person'}` follow.

   These are ADR 0045 events, metadata only. The MCP activity log, agent reports and a future audit view read them.
6. **A person driving the UI is not gated.** A person's own send works as it does today. An assistant proposal is an action by `actor: assistant` that a person approves by clicking Apply. It is recorded that way, including `set_test_script`, which runs model-written code on later sends.

### Mappings

| MCP tier | Class |
|---|---|
| `read`, `ui` | `read` |
| `edit` | `mutation` |
| `destructive` | `destructive` |
| `execute` | `network`, plus the per-environment execute opt-in |

- The MCP secret prompt remains human input. It is not an Approval: the decision is made before the prompt, and the fingerprint check runs after it.
- CLI `restura run` is a person running their own command (`actor: person`, `host: cli`) and is not gated.
- `restura agent eval` tool calls are `actor: agent, host: cli`. With no approver, only auto-approve rules apply, which reproduces `isCiSafePolicy`.

### Adoption, one PR each, identical behaviour unless stated

1. **Agent runs:** `evaluateToolPolicy` moves to rules. It gains `deny`, the ledger, the hint fix of invariant 2, and pre-approval `policy.decision` events.
2. **MCP control runtime:** `needsApproval`, the consent predicates and the fingerprint move to rules and the ledger. Target snapshots are unchanged; the hash moves to HMAC over JCS.
3. **Assistant:** proposals go through `require-approval` rules, and Apply emits audit events.

**Later:**
- CLI tool exposure as rules (it is decided when the run starts and has low value now).
- Host rules.
- **Protected environments.** The flag is only advisory until host rules exist: an agent could copy an environment to an unprotected one. When it lands it must:
  - only ever tighten on import or sync;
  - be cleared only by a person in the UI (MCP and agent edit tools refuse the field);
  - round-trip through OpenCollection as an `x-restura` extension.

**Allowlisted out of the "every non-human path calls `decide()`" ratchet:**
- AI Lab `http-exec`, whose accepted residual risk is recorded in ADR 0023;
- MCP stdio launch consent, which authorises starting a local process and keeps its own HMAC consent.

## Considered Options

- **A general policy engine (OPA/Rego, Cedar).** Rejected for now:
  - it adds a WASM or native runtime to the renderer, Worker and CLI;
  - contributors would need a second language;
  - its evaluation is hard to debug.

  The rule set is small and typed. `PolicyRules` is the seam if user-authored policy files are ever required.
- **Keep per-surface decisions and add missing rules to each.** Rejected. Audit, single-use Approvals and the hint fix would be written four times, and the deny-less agent policy shows the drift is already happening.
- **Decide only in Electron main or the Worker.** Rejected. Decisions are needed on web, desktop and CLI. ADR 0041 already puts MCP control decisions in the renderer that owns the state. Enforcement stays in the sending Backend either way.
- **Merge decisions into the enforcers.** Rejected. The guards are hardened, platform-specific and fail closed. A decision bug must never become an SSRF bug.

## Consequences

- "What may an agent do here, and why" has one testable answer: a pure function with a fixture table per Actor and class.
- New ratchets:
  - every agent, MCP and assistant tool declares a permission class;
  - every non-human action path calls `decide()`, except the allowlisted ones;
  - no approval fingerprint built with `JSON.stringify`.
- One deliberate behaviour change: MCP tools that only self-declare `readOnlyHint + openWorldHint` need approval like any other mutation. The CHANGELOG notes it.
- Cost: three call sites are migrated behind characterization tests, a per-install HMAC key is stored like the stdio consent key, and approval cards show the rule that asked.
