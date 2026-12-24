/**
 * Registers built-in protocol modules with the singleton ProtocolRegistry.
 *
 * Imported once for side effects from the app entry (`src/main.tsx`). Other
 * modules consume the populated registry via `protocolRegistry` from
 * `./registry` (e.g. the collection and workflow runners dispatch through it).
 * Keep this file's import graph minimal — anything pulled in here lands in the
 * initial bundle, before React mounts.
 *
 * So HTTP (the default mode, whose executor the eager HTTP builder needs
 * anyway) is the only protocol registered whole. The others register their
 * light `protocolMeta` with the runtime behind `lazyProtocol`, a separate
 * chunk loaded on first run; connection managers are reached through
 * `withConnectionManager`. Kafka, MQTT and Socket.IO have no runtime beyond
 * their manager, so their `protocol.ts` is already light.
 */

import { captureTabConnection } from '@/features/collections/lib/tabConnectionCopy';
import { graphqlProtocolMeta } from '@/features/graphql/protocolMeta';
import { grpcProtocolMeta } from '@/features/grpc/protocolMeta';
import { httpProtocol } from '@/features/http/protocol';
import { kafkaProtocol } from '@/features/kafka/protocol';
import { mcpProtocolMeta } from '@/features/mcp/protocolMeta';
import { mqttProtocol } from '@/features/mqtt/protocol';
import { socketioProtocol } from '@/features/socketio/protocol';
import { sseProtocolMeta } from '@/features/sse/protocolMeta';
import { websocketProtocolMeta } from '@/features/websocket/protocolMeta';
import { bindTabConnectionCapture } from '@/store/lib/tabConnections';
import { lazyProtocol } from './lazyProtocol';
import { protocolRegistry } from './registry';

protocolRegistry.register(httpProtocol);
protocolRegistry.register(
  lazyProtocol({
    ...grpcProtocolMeta,
    load: async () => (await import('@/features/grpc/protocol')).grpcProtocol,
  })
);
protocolRegistry.register(
  lazyProtocol({
    ...graphqlProtocolMeta,
    load: async () => (await import('@/features/graphql/protocol')).graphqlProtocol,
  })
);
protocolRegistry.register(
  lazyProtocol({
    ...mcpProtocolMeta,
    load: async () => (await import('@/features/mcp/protocol')).mcpProtocol,
  })
);
protocolRegistry.register(
  lazyProtocol({
    ...sseProtocolMeta,
    streams: true,
    load: async () => (await import('@/features/sse/protocol')).sseProtocol,
  })
);
protocolRegistry.register(
  lazyProtocol({
    ...websocketProtocolMeta,
    streams: true,
    load: async () => (await import('@/features/websocket/protocol')).websocketProtocol,
  })
);
protocolRegistry.register(kafkaProtocol);
protocolRegistry.register(mqttProtocol);
protocolRegistry.register(socketioProtocol);

bindTabConnectionCapture(captureTabConnection);
