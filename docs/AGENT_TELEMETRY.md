# Agent telemetry

Agent telemetry is optional and disabled by default. It is available only for the Electron AI Lab and the `restura agent eval` CLI; the web app and Worker do not export agent telemetry.

Restura exports only allowlisted metadata: suite/task/agent identifiers, timing, model/provider names, token and cost totals, tool names/outcomes, and aggregate evaluation state. It never exports prompts, model responses, tool arguments or output, URLs, request bodies, headers, credentials, or error text.

The desktop AI Lab stores Langfuse and OTLP credentials as SecretRef handles. They are resolved only in Electron main. The desktop refuses `source: "env"` credential references (the telemetry config comes from the renderer, so an env ref would let it name any main-process environment variable); env references are a CLI-only feature. The telemetry panel accepts HTTPS destinations and local loopback HTTP collectors; endpoints with query strings, fragments, or embedded credentials are rejected. Before the first export the desktop app resolves the endpoint hostname, rejects loopback/private/link-local/metadata results (loopback only for the explicit loopback collector), and pins the connection to the validated address. When a proxy applies, the proxy resolves the name instead, so only the address you typed is checked. The export IPC is rate-limited per window.

For CI, pass `--telemetry-config telemetry.json`. In the CLI, credentials must be environment references, never inline values:

```json
{
  "enabled": true,
  "target": "langfuse",
  "baseUrl": "https://cloud.langfuse.com",
  "publicKey": { "source": "env", "name": "LANGFUSE_PUBLIC_KEY" },
  "secretKey": { "source": "env", "name": "LANGFUSE_SECRET_KEY" },
  "environment": "ci",
  "sampleRate": 1
}
```

A generic OTLP/HTTP collector uses `target: "otlp"` with an `endpoint` and an `auth` block of `{ "mode": "none" }` or `{ "mode": "bearer", "token": <credential ref> }`:

```json
{
  "enabled": true,
  "target": "otlp",
  "endpoint": "https://otel.example.com/v1/traces",
  "auth": { "mode": "bearer", "token": { "source": "env", "name": "OTEL_TOKEN" } },
  "environment": "ci",
  "sampleRate": 1
}
```

`sampleRate` (0–1) samples whole traces in the desktop app. The CLI currently ignores it and exports every trace.

Spans follow the OpenInference and OpenTelemetry GenAI conventions. Each trace has a root `openinference.span.kind = AGENT` span (`agent.id`, `eval.suite.id`, `eval.task.id`, `eval.trial`). Model calls are `LLM` child spans with `gen_ai.system`, `gen_ai.request.model` and `gen_ai.usage.{input,output}_tokens`; tool calls are `TOOL` child spans with `tool.name`. The desktop exporter also marks failed calls with `error.type` (`model.failure` / `tool.failure`); neither exporter sends error text. Sources: `electron/main/lifecycle/agent-telemetry.ts`, `cli/src/runner/agentTelemetry.ts`.

Langfuse uses its native OpenTelemetry processor. Generic collectors use the OpenTelemetry OTLP/HTTP exporter. Telemetry delivery is best-effort: a failed export is reported locally but never changes an agent suite's pass/fail exit code.
