---
title: Restura state machines and model checking
description: Follow requests, stream sessions, AI runs and collection data through Restura, then check small TLA+ models.
---

This is a code-reading guide for people learning Restura. It covers all nine protocol families, the AI assistant and AI Lab, and the shared features that affect execution, storage, and release evidence. **Read a lifecycle, make a prediction, then check the source or run an experiment.** You do not need a paid API, a production broker, or access to a private network.

The implementation references are pinned to [Restura main at 278b480](https://github.com/dipjyotimetia/restura/tree/278b480b421ff06d586c42433f4b1a759f29619d). The [capability matrix](/reference/capability-matrix/) remains the platform reference. These chapters describe the baseline, not unmerged roadmap work, a production security proof, or a promise that native protocols run in the browser.

## Start with a question

| I want to understand… | Read | Try |
| --- | --- | --- |
| Who owns an HTTP response after I switch tabs, cancel or run again? How does GraphQL fit? | [HTTP and GraphQL](/architecture/learning/http-graphql/) | Send twice against a local fixture; delay the first completion and examine the owning tab. |
| What is a gRPC call versus reflection? Why are MCP transport, capability and consent separate? | [gRPC and MCP](/architecture/learning/grpc-mcp/) | Draw half-close versus full cancellation; compare MCP initialisation with a tool invocation. |
| Why does reconnect not make all events part of the same session? | [WebSocket, Socket.IO, SSE, Kafka and MQTT](/architecture/learning/streams/) | Cancel A, open B, and reason about a late frame for A. |
| What actually happens between a prompt, a tool proposal and an eval score? | [AI assistant and AI Lab](/architecture/learning/ai-lab/) | Read a deterministic mocked tool trial; identify the approval, the effect and the grade. |
| What is saved, shared, synced, tested or reported? | [Shared features and workflows](/architecture/learning/shared-features/) | Simulate an import loss, a script refusal or two writers of the same revision. |
| How do I prove the small model fails when a guard disappears? | [Run the TLA+ models](/architecture/learning/model-checking/) | Run a safe model and a deliberately broken configuration; compare the counterexample with the implementation. |

## The map to keep in your head

```mermaid
flowchart LR
    U["Request / Session / Workflow / Agent run"]
    D["Renderer state: tab, collection, environment"]
    C["Shared protocol and execution rules"]
    W["Web: browser transport or Worker relay"]
    S["Self-host: browser plus Node proxy"]
    E["Desktop: validated Electron IPC and native transport"]
    Input["CLI invocation: files and flags"]
    CLI["CLI: headless transport"]
    R["Response, event, assertion or outcome"]
    P["History, collection files, sync or reports"]
    U --> D
    D --> C
    Input --> C
    C --> W
    C --> S
    C --> E
    C --> CLI
    W --> R
    S --> R
    E --> R
    CLI --> R
    R --> P
```

In the renderer, the [protocol registry bootstrap](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/registry/bootstrap.ts) registers adapters used by collection and workflow dispatch. Lazy loading changes when the code is loaded, not which side owns a send. Read [the registry mode table](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/registry/modes.ts) before assuming that a protocol which can open live is executable as a one-shot workflow step. The Desktop settings UI groups controls, but trusted runtime handlers decide whether a platform can apply them. Use the matrix rather than copying a Desktop setting into a web deployment.

This is a responsibility map, not a universal call stack. Some browser transports are direct, unsupported transitions may stop before transport, and the CLI is not the Desktop app without its windows. Start with [overall architecture](/architecture/overview/) and [shared protocol layer](/architecture/shared-protocol/) when you need the runtime-specific detail.

| Concept | What to track | Common mistake |
| --- | --- | --- |
| Request | Identity of the saved item, owning tab or run, and this execution attempt | Treat the current active tab as the owner of every completion. |
| Session | Logical connection identity **and** current transport attempt | Treat a reconnect or an old callback as the current connection. |
| Workflow or collection run | Ordered steps, inputs, cancellation, outcomes and skipped work | Count a skipped or unsupported item as a passed check. |
| Agent run | Current run and step, pending approval if any, exhausted budgets and terminal reason | Treat a proposed action or server annotation as authorisation. |
| Persisted object | Scope, revision or file identity, what was applied and what was acknowledged | Treat an encrypted share link, a sync operation and a restorable backup as the same thing. |
| Evidence | Source observation, redaction boundary, gaps and what the check actually verified | Turn a recent timeline row or a passing eval score into a claim about a deployed service. |

## Feature coverage index

The chapters group related operations into state machines. The feature-level references below are the way back to the detailed supported combinations and settings; they are not a claim that every individual toggle has a formal proof.

| Family | States or features to follow | Reference |
| --- | --- | --- |
| HTTP / REST | Method, URL and headers; request body; auth and cookies; guarded send; redirects and timing; buffered vs incremental response; history and contract verdict | [HTTP](/protocols/http/) · [network settings](/guides/network-settings/) |
| GraphQL | Query/mutation, introspection and schema, multipart delivery, subscription connect/reconnect and stop | [GraphQL](/protocols/graphql/) |
| gRPC | Descriptors and reflection, mode, wire dialect and the four call shapes, half-close versus cancel, saved conversations and runtime caps | [gRPC](/protocols/grpc/) |
| WebSocket | Handshake/auth, open/send/read, ping/pong, reconnect and disconnected; saved presets versus message history | [WebSocket](/protocols/websocket/) |
| Socket.IO | Manager and socket attempt, namespaces, polling/WebSocket, connect/retry, event ACKs, saved connection versus events | [Socket.IO](/protocols/socket-io/) |
| SSE | Connect/read/backoff, Last-Event-ID, failure, retry budgets, reconnect and stop | [SSE](/protocols/sse/) |
| Kafka | Broker and subscription ownership, produce/consume, admin/transactions and schema registry, flow/commit, credentials and TLS | [Kafka](/protocols/kafka/) |
| MQTT | Client/broker session, connect/reconnect, publish/subscribe/QoS, MQTT 5 correlation, TCP/TLS or WS, preset/metadata | [MQTT](/protocols/mqtt/) |
| MCP | Handshake and capabilities, resource/tool/prompt iteration, notifications, subscriptions, OAuth/stdio, era conformance and Restura’s own control server | [MCP](/protocols/mcp/) · [MCP chapter](/architecture/learning/grpc-mcp/) |
| Context, identity, auth and secrets | Collections and folders, environments, variable inheritance, auth/signing, SecretRef and local/vault boundaries, runtime-specific TLS/mTLS/proxies | [collections](/guides/collections/) · [environments](/guides/environments/) · [auth](/guides/auth/) · [secrets](/guides/secrets/) |
| Automation and assertions | Pre-request and test sandboxes, supported bridge capabilities, run flow, CLI capabilities, workflows, reports, OpenAPI contracts, local mocks and load checks | [scripts](/guides/scripts/) · [workflows](/guides/workflows/) · [load testing](/guides/load-testing/) |
| Portability and durability | Import review and export loss, desktop files/Git, folder sync, S3-compatible sync, encrypted shares, local backup/restore | [import/export](/guides/import-export/) · [sync and Git](/guides/folder-and-git-sync/) · [bucket sync](/guides/s3-bucket-sync/) · [shares](/guides/share-links/) · [backup](/guides/backup/) |
| Editor, capture and desktop shell | Browser capture→review/import; VS Code validation, test explorer and send; desktop updates, deep links, settings, OS shell and shortcuts | [browser capture](/guides/browser-capture/) · [VS Code](/guides/vscode-extension/) · [updates](/guides/electron-updates/) · [deep links](/guides/deep-links/) · [shortcuts](/guides/keyboard-shortcuts/) |
| AI assistant | Request context, provider streaming, tool calls, inline changes and propose/apply, redaction and untrusted tool output | [AI learning chapter](/architecture/learning/ai-lab/) |
| AI Lab | Model and prompt workbench, local/remote providers, dataset evals and judges, HTTP target, Arena, agent suites and grounding, HTTP/MCP/A2A/sandbox tools, cost and run reports | [AI learning chapter](/architecture/learning/ai-lab/) |
| Runtime and troubleshooting | Browser, self-host, Desktop, CLI, platform capabilities, network console/logs, bounded transcripts, opt-in/out controls where present | [platforms](/overview/platforms/) · [debugging](/guides/debugging-tools/) · [streaming timeline](/guides/streaming-timeline/) |

For any future runtime change, add an implementation anchor, at least one observed behavior test and any explicit platform refusal. Updating a model is not a substitute for testing the real boundary.
