---
title: Run the Restura Quint learning models
description: Check four bounded Restura state machines and inspect two deliberately failing controls.
---

A useful model is smaller than the thing it describes. These examples sample four hard boundaries from the code: owning a tab's send slot, fencing stale stream events, authorising an agent tool action, and publishing a collection revision without overwriting a newer write. **They check the abstraction, not the TypeScript implementation.** Use the linked code and tests for the latter.

The models are written in [Quint](https://github.com/quint-co/quint), a specification language with TLA+ semantics and a typed, programming-style syntax.

## Read one transition before running the checker

- **State** is the information that matters to the question, declared with `var`. In a stream model that is the current owner, pending callbacks and which callbacks reached the view, not a TCP packet.
- **`init`** tells the checker where to start. **`step`** lists the actions that can occur; the checker explores eligible orderings rather than playing one hand-written scenario.
- An **invariant** (a `val` such as `NoStale`) must hold in every reachable state of this finite configuration. A **counterexample** is an ordering that breaks one. It is typically more useful than a screenshot of the happy path.
- A **`run`** is a fixed scenario that `quint test` replays. Each model keeps the lesson's key interleaving as a test, so the safe and broken instances show their difference without a search.
- **Liveness** asks whether something eventually happens. These checks cover safety, not fairness, eventual replies, recovery time, or throughput. Intentional terminal states are allowed; deadlock checking is off.

| Model | Checked claim | What the model leaves out |
| --- | --- | --- |
| **HttpSend** | Type correctness, outstanding slot ownership, aborted work excluded from the modeled history path, and current response visibility | Parser and protocol behavior, all script interleavings, complete UI behavior and cancellation of work already on the wire |
| **StreamSession** | A superseded callback can finish but may not enter the current view; cancellation clears the modeled view | Network reconnect policy, QoS, Kafka offsets, broker idempotency, native handler cleanup and timing |
| **AgentRun** | Approval and budget precede modeled dispatch; cancellation blocks a later dispatch | Prompt correctness, external tool safety, live provider and backend behaviour, arbitrary concurrent tools and exact cost math |
| **CollectionSync** | A stale compare token cannot publish; an applied local revision precedes its acknowledgment | Encryption, blobs, retries and merge UI; the integer is an ETag-like token for the lesson, not the provider's actual ETag |

The HTTP and stream chapters tie the identity model to the code; the AI Lab chapter ties approval to specific runtime boundaries. The sync example maps compare-and-swap to [the S3 adapter](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/sync/s3/provider.ts#L113-L132) and apply-then-commit to [the renderer service](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/sync/s3SyncService.ts#L481-L510). See [shared features](/architecture/learning/shared-features/) before inferring other storage providers behave the same.

## Run the safe and broken configurations

You need Node.js and Java 17 or later. Clone the repository; nothing here starts Restura, contacts an upstream service, or needs credentials. From the repository root:

```sh
npm ci --prefix .github/tools/quint --ignore-scripts   # the pinned Quint CLI
npm run models:check
```

The script typechecks every model, runs its `quint test` scenarios, and model-checks each invariant exhaustively with `quint verify --backend tlc`. Quint compiles the spec to TLA+ through Apalache, which the script downloads from a pinned release and checks against its SHA-256, then runs TLC on it. CI runs the same script whenever a model changes. See [the model directory instructions](https://github.com/dipjyotimetia/restura/tree/main/docs/learning/models) to run one model by hand.

Reference check (Quint 0.35.0, Apalache 0.62.4, Java 21). The counts match the earlier TLA+ versions of these models exactly, and the script fails if they drift:

| Instance | Generated states | Distinct states | Result |
| --- | ---: | ---: | --- |
| HttpSendSafe | 299,125 | 55,986 | Invariants hold |
| StreamSessionSafe | 113 | 43 | Invariants hold |
| AgentRunSafe | 18 | 12 | Invariants hold |
| CollectionSyncSafe | 2,075 | 682 | Invariants hold |

The negative controls are separate instance modules in the same files: `StreamSessionBroken` and `CollectionSyncBroken`. Both are **supposed** to end with a counterexample for the named invariant, not a parse or type error, and the script also checks that `TypeOK` still holds on them:

```sh
cd docs/learning/models
quint verify StreamSession.qnt --main StreamSessionBroken --backend tlc --invariant NoStale
quint verify CollectionSync.qnt --main CollectionSyncBroken --backend tlc --invariant NoStaleWrite
```

1. **Stream fence off:** Start → queue A's callback → replace A with B → deliver A. Expect `NoStale` to fail. The `supersededCallback` run replays exactly this. Translate it into a manager regression: observe both resulting B status and visible frames, not status alone.
2. **Compare condition off:** A and B both read revision 1; A publishes; B publishes from its stale read. Expect `NoStaleWrite` to fail; the `racingWriters` run sets it up. Translate this into a guarded adapter test: the stale writer receives a conflict, not a successful overwrite.

Each `quint verify` starts an Apalache server on port 8822 unless you pass `--server-endpoint localhost:<port>`, so don't run two by hand at once (the script gives each call its own port). For quick exploration, `quint run <file> --main <instance> --invariant <name> --backend typescript` simulates random traces. It is fast but samples; only `quint verify` covers every reachable state.

## When to extend a model

Add a state or transition only when it answers a specific unanswered question. If you want to know whether a retry after cancellation can append a live frame, keep the owner and actual write separate. If you want to know whether the UI stays responsive under a burst, this model is not the right evidence: use a bounded runtime test and measure it. When you change a model, update its expected state count in `scripts/check-quint-models.mjs` and say why in the pull request.

[Return to the architecture learning map](/architecture/learning/).
