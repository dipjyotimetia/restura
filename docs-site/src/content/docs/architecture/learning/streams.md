---
title: Streaming protocol state machines
description: Learn connection ownership, reconnect, delivery and transcripts in WebSocket, Socket.IO, SSE, Kafka and MQTT.
---

A **preset** says how to open a session again. A **session** owns transport and handlers. A **transcript** is a bounded view of observations. A **delivery guarantee** belongs to the protocol and its acknowledgments or commits. Neither a timeline row nor a saved preset proves delivery or completeness.

| Protocol | Where it runs | What changes state |
| --- | --- | --- |
| WebSocket | Browser-direct on web; guarded native transport in Electron. The current web renderer does not use the Worker relay merely because a relay exists. The CLI captures a bounded message/time window, not the app's auto-reconnect loop. | Socket identity (browser) or an attempt token (Desktop) fences superseded callbacks. An intentional disconnect clears retry work; an unexpected eligible close can schedule bounded backoff and jitter. Browser handshake/header and frame controls differ from native. [WebSocket manager](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/websocket/lib/websocketManager.ts). |
| Socket.IO | Browser client on web; native-owned/guarded transport on Desktop. A new connection creates a Manager. | Socket and Manager callbacks separately signal transport connected, retrying/exhausted and disconnected. A stale attempt cannot take ownership. An application ACK belongs to a Socket.IO event, not a WebSocket ping frame. [Socket.IO manager](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/socketio/lib/socketioManager.ts). |
| Server-Sent Events | HTTP event response through Web fetch/proxy or Desktop IPC. CLI capture is bounded and does not auto-reconnect. | One logical session can own several wire attempts. Reconnect within it can carry Last-Event-ID/retry state. Explicit cancel clears pending timer, aborts the active attempt and fences late frames. An unsupported response or exhausted retry budget is not a live stream. [SSE manager](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/sse/lib/sseManager.ts). |
| Kafka | Desktop native client; no browser raw-broker transport. Registry, SASL/TLS, topics, partitions and groups are distinct concerns. A connection preset is not a CLI consume run. | Connect and subscribe attempts are separate. Consumer stream replacement, seek and rebalance change what delivery/commit state is current. Ordered decode, emission and offset accounting check the current consumer generation. Never infer group ownership from the UI's connected indicator. [consumer session](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/electron/main/handlers/kafka/consumer-session.ts). |
| MQTT | Desktop native broker client, including when it speaks WebSocket to a broker. Native TLS and network policy still apply. | The client manages reconnection; a replacement must recover tracked subscriptions unless the broker resumed the session. MQTT 5 request/reply has a correlation, timeout and cancellation boundary. Connected alone does not prove subscription or reply. [MQTT manager](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/mqtt/lib/mqttManager.ts). |

Use the [platform capability matrix](/reference/capability-matrix/) for individual header/auth/transport combinations. Desktop has guards that browser-owned transport cannot mirror exactly. Do not turn an unsupported transport or proxy into a quiet fallback.

## The ownership drill

```mermaid
sequenceDiagram
    participant Tab
    participant Manager
    participant Transport
    participant Store
    Tab->>Manager: Open A
    Manager->>Transport: Start dial and handlers for A
    Tab->>Manager: Cancel A, open B
    Manager->>Manager: Invalidate A and record B
    Transport-->>Manager: Late frame or close from A
    Manager->>Manager: Ignore A because it no longer owns the view
    Transport-->>Manager: Open and frame from B
    Manager->>Store: Publish current B state and batch
```

This teaching sequence uses one identity. Production does not use the same counter for all protocols. [session lifecycle helpers](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/lib/shared/streaming/sessionLifecycle.ts) provide token/IPC bookkeeping for several paths; [stream session helpers](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/lib/shared/streaming/streamSession.ts) address listener lifetime, not one retry algorithm. SSE distinguishes session and attempt objects; browser WebSocket compares the actual socket; Kafka has additional stream and assignment state. Orphan cleanup must avoid tearing down B when A's completion comes back.

## Flow control and visible state

[CoalescingBuffer](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/lib/shared/streaming/coalescingBuffer.ts) batches renderer updates by connection. It can evict pending entries, drain before a terminal row or discard a cleared view. **That is not network backpressure.** Kafka's [consumer-flow code](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/electron/main/handlers/kafka/consumer-flow.ts) models separate queue and user pause reasons and resumes only after applicable reasons clear; per-partition operations are a separate path. When learning, record received, decoded, queued/dropped, visible, and committed counts independently.

The [unified timeline store](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/store/useStreamTimelineStore.ts) batches five streaming protocols and caps retained rows and bytes (5,000 events and 8 MiB at this baseline). It preserves a display preview and arrival order, with sanitisation and clipping. It is memory-only, not an immutable audit log, exact reproduction of wire traffic, or proof of causality across protocols.

## Code-reading labs

- Read the [SSE reconnect tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/sse/lib/__tests__/sseManager.reconnect.test.ts) and [Desktop WebSocket manager tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/websocket/lib/__tests__/websocketManagerElectron.test.ts). Explain why reusing a logical connection ID is not reusing an attempt.
- Compare [Socket.IO](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/socketio/lib/__tests__/socketioManager.attempts.test.ts), [MQTT](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/mqtt/lib/__tests__/mqttManager.stale.test.ts) and [Kafka](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/kafka/lib/__tests__/kafkaManager.stale.test.ts) late-completion tests. Does each assertion prove status, transcript mutation, offset commit, or only one of those?
- Read the [Kafka flow tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/electron/main/__tests__/kafka-consumer-flow.test.ts) and [timeline retention tests](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/store/__tests__/useStreamTimelineStore.test.ts). Sketch separate state machines for broker flow control and the display budget.
- Run the [StreamSession model](/architecture/learning/model-checking/). Its counterexample disables the ownership fence; it doesn't talk to a broker or attempt to prove production delivery.
