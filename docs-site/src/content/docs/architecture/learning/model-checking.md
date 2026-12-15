---
title: Run the Restura TLA+ learning models
description: Check four bounded Restura state machines and inspect two deliberately failing controls.
---

A useful model is smaller than the thing it describes. These examples sample four hard boundaries from the code: owning a tab's send slot, fencing stale stream events, authorising an agent tool action, and publishing a collection revision without overwriting a newer write. **They check the abstraction, not the TypeScript implementation.** Use the linked code and tests for the latter.

## Read one transition before running TLC

- **State** is the information that matters to the question. In a stream model that is the current owner, pending callbacks and which callbacks reached the view, not a TCP packet.
- **Init** tells TLC where to start. **Next** lists the actions that can occur; the checker explores eligible orderings rather than playing one hand-written scenario.
- An **invariant** must hold in every reachable state of this finite configuration. A **counterexample** is an ordering that breaks one. It is typically more useful than a screenshot of the happy path.
- **Liveness** asks whether something eventually happens. The configurations here check safety, not fairness, eventual replies, recovery time, or throughput. Intentional terminal/stuttering states are allowed; deadlock checking is disabled explicitly.

| Model | Checked claim | What the model leaves out |
| --- | --- | --- |
| **HttpSend** | Type correctness, outstanding slot ownership, aborted work excluded from the modeled history path, and current response visibility | Parser and protocol behavior, all script interleavings, complete UI behavior and cancellation of work already on the wire |
| **StreamSession** | A superseded callback can finish but may not enter the current view; cancellation clears the modeled view | Network reconnect policy, QoS, Kafka offsets, broker idempotency, native handler cleanup and timing |
| **AgentRun** | Approval and budget precede modeled dispatch; cancellation blocks a later dispatch | Prompt correctness, external tool safety, live provider and backend behaviour, arbitrary concurrent tools and exact cost math |
| **CollectionSync** | A stale compare token cannot publish; an applied local revision precedes its acknowledgment | Encryption, blobs, retries and merge UI; the integer is an ETag-like token for the lesson, not the provider's actual ETag |

The HTTP and stream chapters tie the identity model to the code; the AI Lab chapter ties approval to specific runtime boundaries. The sync example maps compare-and-swap to [the S3 adapter](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/sync/s3/provider.ts#L113-L132) and apply-then-commit to [the renderer service](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/sync/s3SyncService.ts#L481-L510). See [shared features](/architecture/learning/shared-features/) before inferring other storage providers behave the same.

## Run the safe and broken configurations

Use Java 21 or a compatible Java runtime and [TLC from the official TLA+ tools release](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0). See [the command-line documentation](https://github.com/tlaplus/tlaplus/blob/master/USE.md). Clone the repository and follow the [model directory instructions](https://github.com/dipjyotimetia/restura/tree/main/docs/learning/models). The jar stays outside the repo; nothing here starts Restura, contacts an upstream service, or needs credentials.

```sh
cd docs/learning/models
# Set TLA2TOOLS_JAR to the absolute path of the official tla2tools.jar first.
(
set -e
: "${TLA2TOOLS_JAR:?Set the absolute path to the TLC jar first}"
tmp=$(mktemp -d)
for model in HttpSend StreamSession AgentRun CollectionSync; do
  java -cp "$TLA2TOOLS_JAR" tlc2.TLC -workers 1 -metadir "$tmp/$model" \
    -config "$model.cfg" "$model.tla"
done
)
```

Verified reference check (one worker, Java 21, TLC from release tag v1.8.0):

| Configuration | Generated states | Distinct states | Result |
| --- | ---: | ---: | --- |
| HttpSend | 299,125 | 55,986 | Invariants hold |
| StreamSession | 113 | 43 | Invariants hold |
| AgentRun | 18 | 12 | Invariants hold |
| CollectionSync | 2,075 | 682 | Invariants hold |

For the negative controls, use the same command with `-config StreamSessionBroken.cfg StreamSession.tla` or `-config CollectionSyncBroken.cfg CollectionSync.tla` and a fresh metadata directory. Add `-noGenerateSpecTE` to keep trace-exploration files out of the checkout. Both are **supposed** to return nonzero with an invariant violation, not a parser error:

1. **Stream fence off:** Start → queue A's callback → replace A with B → deliver A. Expect `NoStale` to fail. Translate this into a manager regression: observe both resulting B status and visible frames, not status alone.
2. **Compare condition off:** A and B both read revision 1; A publishes; B publishes from its stale read. Expect `NoStaleWrite` to fail. Translate this into a guarded adapter test: the stale writer receives a conflict, not a successful overwrite.

## When to extend a model

Add a state or transition only when it answers a specific unanswered question. If you want to know whether a retry after cancellation can append a live frame, keep the owner and actual write separate. If you want to know whether the UI stays responsive under a burst, this model is not the right evidence: use a bounded runtime test and measure it.

[Return to the architecture learning map](/architecture/learning/).
