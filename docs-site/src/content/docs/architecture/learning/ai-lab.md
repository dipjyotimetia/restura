---
title: AI assistant and AI Lab lifecycles
description: Trace provider execution, evaluation, approvals, and agent evidence.
---

Source baseline: [Restura 278b480](https://github.com/dipjyotimetia/restura/tree/278b480b421ff06d586c42433f4b1a759f29619d), verified as main during the audit. Paths below are repository-relative. These tools answer different questions: **Chat** assists an engineer in a request tab; **Playground** tries prompts; **Evals** score tasks repeatedly; **Arena** compares models; **Agent Suites** test multi-step tool-using behavior. Do not conflate a passing eval, a human-approved action and a production readiness verdict.

## Chat: context follows the request

Begin in `src/features/ai/components/ChatPanel.tsx` and `src/features/ai/store.ts`. Follow `lib/contextSnapshot.ts`, `promptBuilder.ts`, and `streamConsumer.ts` into `electron/main/handlers/ai-handler.ts`. The renderer builds selected context; the main-process boundary sends/provider-streams the call. A response or tool output is untrusted context, not policy. The README describes URL handling precisely: userinfo/fragment removed, query keys retained with masked values, secret-shaped path segments masked; hostname and other path labels may remain. Treat redaction and fencing as distinct: removal limits disclosure, fencing tells the model which text is data, and neither authorizes a tool or guarantees arbitrary sensitive values were detected. Study `src/features/ai/agent/agentSession.ts`, `tools.ts` and `proposalPreview.ts` for the distinction between proposed edits and applied effects.

Desktop auth keeps supported credentials behind OS-backed secret handles; do not move their resolution into React. Provider calls are external whenever the selected provider is external, even though Restura is local-first. The hosted Worker does not offer the desktop AI backend. Read ADR 0010 and compare `electron/main/__tests__/ai-handler.test.ts` against this mental model. Exercise without credentials: inspect the context builder fixtures and write out which selected context crosses IPC, which is sent to a provider, and which survives in reports.

## AI Lab: prompts, cells and comparison

The desktop workspace is `src/features/ai-lab/components/AiLabWorkspace.tsx`. Start in `Playground.tsx`, `ProviderManager.tsx`, `ProviderCredentialEditor.tsx`, `ModelCatalog.tsx`, `CapabilityOverrides.tsx`, and `lib/llmClient.ts`, then inspect `electron/main/handlers/ai-lab-handler.ts`. The provider catalog, connection, credentials and model capability overrides are separate; provider selection is not evidence a model accepts every option or tool. Supported provider surfaces include OpenAI-style chat/Responses where applicable, Anthropic, OpenRouter, Hugging Face, OpenAI-compatible/local Ollama, Azure OpenAI, Gemini and Bedrock; do not infer every catalog entry works in every runner. CLI model credentials come from environment references rather than Desktop handles. A report/export is a separate sensitive-data surface even when credential values are never embedded.

1. **Playground:** edit a prompt and model/run parameters, inspect output. Follow `promptTemplate.ts`, model options and provider capability controls. Spot where a template variable becomes actual provider input.
2. **Dataset evals:** `DatasetEditor.tsx`, `EvalBuilder.tsx`, `datasetIo.ts`, `datasetFromHistory.ts` and import/generation dialogs cover authored and imported rows (including JSONL/CSV, history, OpenAPI and red-team helpers). Prefer a synthetic held-out split. A history-derived example is not safe to publish merely because the input was captured locally.
3. **Execution:** `useEvalRun.ts` delegates to `evalRunner.ts`/`execCell.ts` and the concurrency pool. Think case × model, with multiple scorers per completed cell and explicit skip/error/cancel statuses. Follow `scorers.ts`, `EvalToolsEditor.tsx`, `judgePolicy.ts`, and `JudgeAnchorsEditor.tsx` for deterministic/script, tool-call, judge and pairwise paths. A judge has its own provider call, cost and failure mode; a judge cannot simultaneously be the model under test. Sample counts and calibration anchors matter; do not treat stochastic votes as deterministic assertions.
4. **Arena:** `Arena.tsx` → `useArenaRun.ts`, `arenaRunner.ts`, `elo.ts`. A comparative rating depends on tasks and judging policy. Keep raw pair outcomes, uncertainty and unrated cases visible; Elo is not absolute correctness or a production recommendation.
5. **HTTP exec:** ADR 0023 documents the separate desktop-only target. Follow the real request executor rather than a parallel send path. It is not the simple text-generation dataset target; qualify approvals/outbound controls separately. No live sends in these exercises.

Read ADRs 0020, 0023, 0037 and 0038, then compare `reportExport.ts`, `ReportView.tsx` and the run-engine report envelope/repository/sanitizer. Report **scope** (which cells actually scored) alongside thresholds; an unrun cell is not evidence of correctness. Budget/time exhaustion is not a silently evaluated pass.

## Agent Suites: authority, grounding and outcome

Start `AgentWorkbench.tsx` → `run-engine/agentRunService.ts` → `shared/agent-lab/suite-runner.ts`/ `runner.ts`. A suite defines tasks and trials; runner resolves declared tool sources, calls the selected provider, checks policy/approval, and places bounded, fenced results back in model context. Outcomes can include output/trajectory/tool-call/cost graders and repetitions; use stable expected outcomes and hard negative cases instead of assuming more tool calls is better. `bundle.ts` supports fixture/baseline gates useful for reproducible CI; this re-evaluates controlled inputs, not guaranteed replay of real remote execution.

- **Authority:** inspect `policy.ts`, `tool-resolver.ts` and Desktop `ApprovalDialog.tsx`. A model asking is not authorization. Desktop approval is separate from a CLI CI-safe policy; anonymous provider/MCP text cannot grant permission. Keep approved call arguments fixed until dispatch. Cancellation can prevent a future call, not undo one already dispatched.
- **Sources:** Desktop adapters in `agentTools.ts`, `agentMcpTools.ts`, `agentA2aTools.ts`; CLI adapters in `cli/src/runner/agentTools.ts`, `agentMcpClient.ts`, `agentGrounding.ts`, with runtime manifest parsing in `cli/src/commands/agentRuntime.ts`. Selected saved HTTP requests, MCP tools and A2A sources have separate allowlist/transport contracts. A2A card RPC must remain within the configured origin on the CLI path; a readOnly declaration is an operator assertion, not a guarantee that the remote service cannot mutate. The QuickJS WASM sandbox uses a fresh bounded runtime for its supported tool and no network/host filesystem in that headless profile.
- **Grounding:** trace the selected collections/requests or remote tools through `shared/agent-lab/grounding.ts` and the runtime adapter. Review what goes into context and how provenance is attached. A cited selection identifies a source, not its correctness.
- **Budgets:** compare step/tool count, deadline, output tokens and cost. Model-reported usage can arrive after a call. Unknown prices/usage under a bound are explicit failures, not zero dollars. Review cost and cancellation paths in `runner.ts`, `suite-runner.ts` and the CLI README. A bound that stops subsequent calls is not proof the last call stayed under the threshold.
- **Reports and telemetry:** inspect `reportSanitizer.ts`, `reportRepository.ts` and shared `telemetry.ts`. Desktop bounded/sanitized persisted reports and metadata-only telemetry differ from `restura agent eval --output`, whose local full trace can include task inputs and tool/model output. Restrict artifact ACL/retention; metadata-only is not anonymous.

## Headless versus Desktop

| Surface | At this baseline |
|---|---|
| Chat/Playground/Arena | Desktop experience; don't claim equivalent CLI UX. |
| Dataset eval | `restura eval run <file.eval.json>`; exported config uses env refs, supports judges subject to policy, split selection, JUnit and JSON. A cost cap serializes model calls; the crossing call can incur spend. Desktop HTTP-exec is not available here. |
| Agent Suite / Agent Bundle | `restura agent eval <suite-or-bundle.json>`; narrower provider/runtime profile. Rejects unsupported suite config such as Desktop handle credentials, unregistered sandbox IDs, suite base URL overrides and judge graders. CI policy is opt-in and only read auto-approvals are allowed. |
| MCP Inspector / Desktop MCP control | Distinct from Agent Suite permission. `restura mcp conformance` tests interoperability; it does not expose a CLI MCP control server. |

For command contracts, exact flags and exit reasons, read `cli/README.md` sections Agent eval, Dataset eval and MCP conformance. For evidence without paid calls, start with `cli/src/commands/__tests__/agentRuntime.test.ts`, `cli/src/runner/__tests__/agentGrounding.test.ts`, `agentMcpClient.test.ts` and `agentA2aTools.test.ts`; use local fixtures and mock adapters only. Quiz yourself: can a locally saved request, remote tool metadata, model explanation or stale approval authorize a new call? Explain independently why not at each boundary.

## Small formal exercise

`models/AgentRun.tla` abstracts one network-capable approval slot under an integer budget. Check that dispatch never occurs without a matching approval, spending never exceeds the unit budget in this model, and the cancelled state cannot dispatch. Browser/UI, multiple pending actions, expiry, request identity digests, transport policy, providers, retries and actual post-call price metering are outside the abstraction. A dispatch that already happened before cancellation stays historical. This is a model of desired control flow, not a proof of Restura implementation.

Run `AgentRun` using the shared [model-checking instructions](/architecture/learning/model-checking/). Reference run with `Budget = 2`: 18 states generated, 12 distinct states, depth 9, no invariant violation. Deadlock checking is disabled because cancellation is an intentional terminal state. The search makes no liveness/fairness claim (an approver can simply never answer).
