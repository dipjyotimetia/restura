---
title: gRPC and MCP lifecycles
description: Trace binary RPC, reflection, session startup, and tool consent.
---

**Evidence baseline:** Restura main at `278b480b421ff06d586c42433f4b1a759f29619d`. The diagrams below are learning models of sampled code paths, not generated traces, formal model checking, or proof that all network and cancellation races are covered. Treat linked tests as evidence of what the repo checks, not as runs performed for this chapter. The [capability matrix](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/docs/CAPABILITY_MATRIX.md) is the starting point for platform differences. Draft enterprise changes are excluded.

## gRPC: schemas, calls and two ways to stop

A gRPC method has an input message, an output message, and one of four shapes: unary, server-streaming, client-streaming, or bidirectional. A method name tells the client where to send; its descriptors tell the client how to turn edited JSON into protobuf and decode the reply. **Reflection fetches descriptors, not application responses.** When reflection is unavailable or intentionally disabled, supply the fixture's .proto files or a descriptor set instead. Treat a changed descriptor as a different contract; a successful reflection call is not proof that the business RPC works.

### Follow the two paths

1. **Discovery:** the [reflection client](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/grpc/lib/reflection/reflectionClient.ts) supplies descriptors to shared [descriptor handling](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/protocol/grpc-reflection-descriptors.ts) and [registry](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/protocol/grpc-registry.ts). Reflection and RPC can fail separately; check the route, metadata/auth, and what runtime you are using. The [schema drift checks](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/protocol/grpc-schema-drift.test.ts) characterize comparison behavior.
2. **Execution:** the editor starts a method using the registered schema. On Desktop the [Electron main handler](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/electron/main/handlers/grpc-handler.ts) owns the underlying call, scoped by stream ID and renderer owner. The UI owns controls and display, not the socket. The [view cleanup hook](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/grpc/hooks/useTabStreamControls.ts) connects teardown to cancellation. Distinguish protobuf messages and final **gRPC status** from HTTP transport status; status can fail after one or more successful messages. See [status-detail tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/protocol/grpc-status-details.test.ts).

```mermaid
sequenceDiagram
  participant UI as gRPC editor
  participant Main as Electron main / stream registry
  participant S as Approved fixture service
  UI->>Main: Reflect or select supplied descriptors
  Main->>S: Reflection when requested
  S-->>Main: Descriptor bytes / reflection error
  UI->>Main: Start call with stream ID + method
  Main->>S: Open RPC
  UI->>Main: Write protobuf message(s) through controls
  Main->>S: Send request messages
  alt Finish sending (half-close)
    UI->>Main: Half-close writes
    Main->>S: End request stream only
    S-->>Main: Remaining replies and final status
    Main-->>UI: Replies then final status
  else Cancel or owning view goes away
    UI->>Main: Cancel owned call
    Main->>S: Terminate call
    Main-->>UI: Cancellation / cleanup, no success inference
  end
```

**Half-close is not cancel.** For a client or bidirectional stream it says “no more input,” while replies may still arrive. Cancel stops the whole call. A timeout, disconnect or status error is different from success, even when the UI shows partial messages. Main handles races during stream registration and authorization, including queued early writes and a half-close that can arrive before registration; the accepted call owns cleanup. Cancellation cannot undo a request the server already processed: use a synthetic, read-only or disposable fixture.

| Runtime | What to expect at the baseline |
| --- | --- |
| Desktop | Native gRPC for unary and streaming, including interactive client and bidi calls. The native-to-Connect fallback is selective, not a retry on arbitrary transient failure. The native path tunnels through the configured proxy, and refuses one it cannot honour rather than silently bypassing it. |
| Hosted web | Unary Connect via the web relay; server streaming can use a direct browser connection when CORS and the transport allow it. Do not assume Desktop native or client/bidi capability is available. |
| CLI | Auto mode is Connect-only rather than native-first. Support varies by explicit transport; client/bidi over Connect uses HTTP/2 and a batch/half-duplex collection-run pattern: write input, half-close, then read results. It is not equivalent to a live interactive Desktop bidirectional session. |
| Self-host | Inspect the Node relay and browser constraints separately; an on-prem web deployment is not Electron. Confirm the exact transport/auth row in the capability table rather than inferring access from network location. |

**Safe lab:** choose a controlled greeting or status fixture. First load its descriptors without sending a business call; then run its unary method; finally read two messages from a server-streaming fixture and cancel. On a controlled client-streaming fixture, compare finishing writes with cancel. Capture *terminal* status along with any messages; a partial response is not a pass. Start with [Desktop gRPC E2E](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/e2e-electron/specs/grpc.spec.ts), [stream-control unit tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/grpc/components/__tests__/GrpcStreamingPanel.test.tsx), [CLI client-stream tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/cli/src/runner/__tests__/grpcClientStream.test.ts), and [protocol adapter decision](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/docs/adr/0022-grpc-connectrpc-transport.md).

## MCP: two directions, separate trust decisions

**Restura as MCP client** connects to a selected MCP server to inspect its capabilities and, when chosen, call its tools. **Restura as MCP control server** exposes a consent-gated view of the running Desktop app to an external agent. “I connected to an MCP server” tells you nothing about whether an agent can control Restura; these are opposite directions.

### Client: connect, discover, call, stop

- **Streamable HTTP:** a JSON-RPC request/response may share a stream with server messages. For a legacy session, initialize and send initialized notification; track negotiated state, session and protocol headers, then list capabilities or call a tool. Web supports this transport and the legacy path, including one re-initialization on session expiry and a disconnect attempt; it lacks the standalone listening/resumption flow documented for Desktop. Keep transport health separate from tool application errors.
- **Legacy HTTP+SSE:** the Desktop client supports the older HTTP+SSE transport. CLI conformance can also inspect it in the legacy era. Do not confuse the server-to-client event stream with a generic SSE REST request, and do not ask a legacy-only transport to negotiate the modern conformance mode.
- **stdio on Desktop:** Desktop main starts the selected executable with no shell after explicit per-launch native consent, passes a restricted environment, and owns child cleanup. Web and CLI never spawn it. A disabled imported stdio placeholder is not runnable. Review command, arguments, environment and permissions before consent; use only a tiny, known local fixture. See [stdio design](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/docs/adr/0030-mcp-stdio-transport.md) and [Desktop stdio E2E](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/e2e-electron/specs/mcp-stdio.spec.ts).
- **OAuth for MCP:** Desktop main handles protected-resource discovery, supported registration, system-browser PKCE and a loopback callback, with token persistence/refresh behind the main-process boundary. Web/self-host and CLI do not initiate this browser login; use a deliberately provided, scoped test credential in a secure setup when appropriate. MCP OAuth support does not imply Desktop HTTP auth-code support. See the [Electron MCP OAuth decision](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/docs/adr/0031-mcp-oauth-in-electron-main.md) and [OAuth integration tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/electron/main/__tests__/mcp-oauth.integration.test.ts).

For a no-write lab, use a reviewed toy server that only lists tools and returns a fixed synthetic greeting. Inspect the tool descriptor before invocation; compare the expected structured output shape with the observed response, then disconnect. Use the repo's [shared session](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/protocol/mcp-session.ts), [CLI session tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/cli/src/runner/__tests__/mcpSession.test.ts), [MCP E2E](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/e2e-electron/specs/mcp.spec.ts), and [shared conformance tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/protocol/mcp-conformance.test.ts) to connect each operation with its exercised boundary.

**Reporting:** the Desktop conformance feature and [`restura mcp conformance` CLI](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/cli/src/commands/mcp.ts) exercise protocol eras (legacy and the revision pinned in the matrix), inspect listings/descriptors, and produce Markdown or JSON. A supported-era finding can fail at the configured threshold; evaluating no successful era is not a clean pass. Optional tool samples and output-schema checks apply only to the cases actually provided and executed. A report cannot prove a server's tool annotations truthful, tool behavior safe, or conformance for unobserved paths. The CLI [report tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/cli/src/commands/__tests__/mcp.test.ts) show reporting and exit behavior.

### Control server: the local agent must earn each capability

```mermaid
sequenceDiagram
  participant A as Local agent / optional stdio shim
  participant M as Desktop main on loopback
  participant R as Owning renderer
  participant H as Human
  A->>M: Call with local bearer credential
  M->>M: Validate request, bounds and local origin policy
  M->>R: Forward registered tool call
  R->>R: Re-read settings and scoped consent
  alt Hidden or disallowed
    R-->>A: Refuse
  else Approved read
    R-->>A: Return shaped / redacted result
  else Send, delete or edit requiring approval
    R->>H: Show exact action for approval
    H-->>R: Approve or deny
    R->>R: Recheck consent and prepared fingerprint
    R-->>A: Refuse or run allowed action and redact result
  end
```

The [control-server ADR](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/docs/adr/0041-mcp-control-server.md) and [main listener](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/electron/main/handlers/mcp-control-server.ts) explain the loopback bind, bearer token and origin protections. The [shared catalogue](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/mcp-server/control-tools.ts) defines input schemas and tool tiers. The optional stdio shim relays into this running instance; it is not the same as launching an external MCP server in client mode and it is not a CLI-hosted MCP server.

Collection and environment grants are separate; read consent is not send consent. The server defaults off and objects default hidden. Deletes and sends always prompt; edits can be auto-approved only in a configured mode, while script changes still ask. Approvals bind to prepared state and are checked again before execution. Agent writes go through the owning renderer's existing state/actions and the normal runner where relevant. Secrets are entered by the human in Restura, not returned to the agent. Reads/results are redacted and bounded; that does not justify using real secrets in a demo. Owner reload, cancellation, or changed consent can invalidate work. Verify real controls via [Desktop MCP control E2E](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/e2e-electron/specs/mcp-control-server.spec.ts); none of the diagrams establishes formal security or runtime parity.
