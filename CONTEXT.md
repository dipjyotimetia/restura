# Restura

A multi-protocol API client that ships as a web app, a self-hosted server, and a desktop app, with an AI assistant that can read request context.

## Language

### Protocols

**Protocol**:
One of the nine things Restura can talk: HTTP, GraphQL, gRPC, WebSocket, Socket.IO, SSE, Kafka, MQTT, MCP.
_Avoid_: Mode, type, transport

**Request**:
A one-shot Protocol interaction that is saved to a collection and can be re-sent from it: HTTP, gRPC, SSE, MCP and GraphQL. GraphQL is stored as an HTTP Request with a GraphQL body.
_Avoid_: Call, message

**Session**:
A long-lived connection Protocol interaction: WebSocket, Socket.IO, Kafka and MQTT. Only its connection setup is saved to a collection (a connection item for WebSocket and Socket.IO, a connection preset for Kafka and MQTT, desktop-only to save), and it reopens prefilled; the live connection and its messages stay in the protocol store and are never saved. The collection runner skips saved Sessions; the CLI runs only WebSocket ones.
_Avoid_: Connection (when meaning the whole user-facing interaction)

### Workspace

**Tab**:
An open, editable working copy of a Request or saved Session setup. It is dirty when it differs from its saved original; a Tab with no saved original is unsaved until first saved.
_Avoid_: Request (for the editable copy), draft

**Collection**:
A saved, named tree of folders, Requests and Session setups, with shared auth, variables and scripts inherited by the Requests beneath.
_Avoid_: Project, workspace

**History entry**:
A snapshot of a Request exactly as it was sent, with its response, independent of any saved version.
_Avoid_: Log, past request

### Running many Requests

**Collection run**:
Executing a Collection's Requests in tree order, with scripts passing state between them.
_Avoid_: Batch, runner

**Workflow**:
An authored flow (sequencing, branching, loops, typed data) that belongs to a Collection and calls its Requests.
_Avoid_: Pipeline, chain

**Load test**:
Repeating a single HTTP Request at a set iteration count and concurrency to measure performance, not correctness.
_Avoid_: Stress test, benchmark

**Execution**:
Any one thing Restura carries out and reports on as a whole: a single send, a Collection run, a Workflow run, an Agent run, an Eval run or a Load test. Each is one trace of Execution events (ADR 0045).
_Avoid_: Run (unqualified), job

**Step**:
One unit inside an Execution with its own start, finish and outcome: a request send, a workflow task, a model call or a tool call. A retry is a new Step.
_Avoid_: Item (when meaning the executed unit), span (the telemetry term)

**Execution event**:
One versioned, metadata-only fact about an Execution or one of its Steps (started, exchange, message, assertion, contract, policy decision, finished), ordered within the Execution.
_Avoid_: Trace event (the agent-only subset), log line

**Outcome**:
How an Execution or Step ended: passed, failed, error, cancelled or skipped. Stopping, aborting and interrupting are all cancelled.
_Avoid_: Status (for the end result), aborted, stopped, interrupted

### Policy

**Actor**:
Who initiated an action: a person (in the UI, or running the CLI), the AI assistant, an agent in an Agent run, or an external MCP client. A name an actor reports about itself never changes what it may do.
_Avoid_: User (for non-humans), client, caller, CI (CI is where a person's command or an agent runs, not an Actor)

**Policy decision**:
The answer (allow, deny or require approval) that the policy layer gives a non-human Actor's action before it is prepared. A guard rail against a misbehaving agent, not a security boundary: it never loosens a guard, and the guards in the sending Backend still apply (ADR 0046).
_Avoid_: Permission check, guard (that is enforcement)

**Approval**:
A person's yes to one exact pending action, bound to its arguments and the target as they were shown, used once and expiring. MCP approval is one kind.
_Avoid_: Consent (standing permission), confirmation

**Protected environment**:
An Environment the user has explicitly marked so that Actors other than a person need Approval to send with it or change it. Not inferred from the Environment's name or colour. Planned (ADR 0046); only a person can clear the mark.
_Avoid_: Production environment (as a rule), locked environment

### Variables and secrets

**Environment**:
A named set of Variables selected as the active context for sending Requests; may extend a base Environment.
_Avoid_: Profile, config

**Variable**:
A named value substituted into Requests, defined on an Environment, Collection or folder and inherited by what lies beneath.
_Avoid_: Parameter, constant

**Secret**:
A value whose plaintext the renderer must not hold; it is resolved only at the moment a Request is sent.
_Avoid_: Credential, sensitive value

**Secret reference**:
The pointer form of a Secret, either a local handle or an external provider reference (AWS, Google, Azure). Only the send path resolves it.
_Avoid_: Secret handle (as the umbrella), vault entry

**Private**:
A Variable flag meaning its value stays on this machine and is excluded from export and Git sync. It says nothing about the renderer seeing it.
_Avoid_: Secret, hidden

### Deployment

**Target**:
One of the three ways Restura ships from the single renderer: Desktop, Web, or Self-hosted.
_Avoid_: Platform, harness, environment

**Desktop**:
The Electron Target; the renderer talks to the Electron main process and there is no Worker.
_Avoid_: Electron app (when meaning the Target)

**Web**:
The Cloudflare Target; a static SPA on Pages talking to a Cloudflare Worker.
_Avoid_: Cloud, hosted

**Self-hosted**:
The Docker or Node Target; one Node process serves the SPA and the API on a single port.
_Avoid_: Docker build, on-prem

**Backend**:
What the renderer talks to for outbound traffic on a given Target: the Electron main process, the Cloudflare Worker, or the Node server.
_Avoid_: Server (for Desktop), proxy

### MCP

**MCP request**:
A Request in which Restura acts as an MCP client, calling a tool, resource or prompt on someone else's MCP server.
_Avoid_: MCP call, MCP connection

**MCP server mode**:
Restura acting as an MCP server, exposing its own collections and actions to an external agent. Hosted by the running desktop app; `Restura --mcp-server` is a stdio relay to it (ADR 0041). An agent's access is set by **MCP consent** (per collection / environment), and its changes and sends wait for **MCP approval** in the app.
_Avoid_: MCP integration, MCP plugin

**MCP consent**:
What the user lets an agent do in MCP server mode: per collection `hidden`, `read-only`, `edit` or `full` (full adds sending); per environment `hidden`, `read-only` or `edit`, plus a separate "agents may send with this environment" flag; and request history `hidden` or `read-only`. Everything starts hidden.
_Avoid_: permissions, sharing (alone)

**MCP approval**:
The in-app card the user answers before an agent's call runs. Deletes, sends and script changes always need one; plain edits need one unless the approval mode is "auto-approve edits". An approval covers only the exact state the user saw.
_Avoid_: confirmation, consent (that is MCP consent)

**Tool tier**:
The risk class of an MCP server-mode tool — `read`, `ui`, `edit`, `destructive` or `execute` — which decides the consent level it needs and whether it needs MCP approval.
_Avoid_: tool type, permission level

### AI

Bare "run" is ambiguous across this repo; always qualify it (Collection run, Eval run, Arena run, Agent run).

**AI assistant**:
The in-app chat that can read the current Request and response context, with secrets and URLs redacted.
_Avoid_: Copilot, chatbot

**AI Lab**:
The Desktop-only workbench for testing prompts and models: Playground, Datasets, Evals, Arena and Agents.
_Avoid_: Eval workbench, LLM playground (as the whole)

**Dataset**:
A set of test cases (possibly multi-turn) that an Eval run scores models against.
_Avoid_: Test set, corpus

**Eval run**:
Scoring one or more models against a Dataset using scorers, such as deterministic checks, scripts, judges and tool-call checks.
_Avoid_: Benchmark, test run

**Arena run**:
Pairwise model-versus-model judging that produces an Elo leaderboard and win-rate matrix.
_Avoid_: Tournament, battle

**Agent run**:
A bounded, tool-using model loop executed against a versioned Agent suite, graded on its task and trace.
_Avoid_: Agent eval, agent session

### Mocks and contracts

**Mock server**:
A Desktop-only local server that replays responses recorded in History, or routes generated from a Collection's Contract, in place of a real upstream.
_Avoid_: Stub, fake API

**Contract**:
An OpenAPI or Swagger spec attached to a Collection or folder that describes what its Requests should send and receive.
_Avoid_: Schema, API definition
