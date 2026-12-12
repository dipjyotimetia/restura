/**
 * Data-only descriptor for every workspace `RequestMode`.
 *
 * One entry per mode, in new-request menu order. Everything the shell needs to
 * list, label, gate or seed a mode lives here so adding a mode is one entry,
 * not a hunt across the tab strip, palette, empty state and store. The
 * `Record` over the union makes a missing entry a compile error — same
 * technique as `isConnectionMode` (`shared/types/request.ts`).
 *
 * Deliberately NOT here: React panes (they must stay lazy in the route),
 * Request factories and per-mode URL readers (they pull in stores/builders).
 * Keep this module's imports type-only so it never drags a chunk into the
 * initial bundle.
 *
 * `RequestType` vs `RequestMode`/`modeOverride` (ADR-0002) is a separate
 * concern; this descriptor is keyed by `RequestMode` only.
 */
import type { ProtocolName } from '@/components/ui/spatial/ProtoChip';
import type { CapabilityName } from '@/lib/shared/capabilities';
import type { RequestMode } from '@/types';

export interface ModeDescriptor {
  /**
   * Full protocol name ("WebSocket", "Socket.IO", "GraphQL"). Every new-request
   * surface (the "+" picker, "Open as…", empty state, welcome, palette) shows
   * this, so they can't drift apart again.
   */
  label: string;
  /** Command-palette "New" entry label — always `New <label> request`. */
  commandLabel: string;
  /** Protocol chip text. */
  chip: ProtocolName;
  /** Needs the desktop app (raw TCP); shown disabled + badged on web. */
  desktopOnly?: boolean;
  /** Capability row whose notes explain the desktop-only gating. */
  capability?: CapabilityName;
  /** True when "Open as…" can carry a URL onto the new tab (see `openAs.ts`). */
  carriesUrl: boolean;
  /**
   * Overrides applied to the HTTP placeholder request when opening a
   * `modeOverride` tab of this mode (GraphQL rides an HTTP-shaped request).
   */
  httpSeed?: { name: string; method: 'POST'; bodyType: 'graphql' };
  /** Collection runner can drive a single-shot `runRequest` (SSE: a bounded capture). */
  runnable: boolean;
  /** Runner stops before sending when a pre-request script calls `skipRequest()`. */
  honorsSkipRequest: boolean;
}

export const MODE_DESCRIPTORS: Record<RequestMode, ModeDescriptor> = {
  http: {
    label: 'HTTP',
    commandLabel: 'New HTTP request',
    chip: 'HTTP',
    carriesUrl: true,
    runnable: true,
    honorsSkipRequest: true,
  },
  graphql: {
    label: 'GraphQL',
    commandLabel: 'New GraphQL request',
    chip: 'GQL',
    carriesUrl: true,
    httpSeed: { name: 'New GraphQL Request', method: 'POST', bodyType: 'graphql' },
    runnable: true,
    honorsSkipRequest: true,
  },
  grpc: {
    label: 'gRPC',
    commandLabel: 'New gRPC request',
    chip: 'GRPC',
    carriesUrl: true,
    runnable: true,
    honorsSkipRequest: true,
  },
  websocket: {
    label: 'WebSocket',
    commandLabel: 'New WebSocket request',
    chip: 'WS',
    carriesUrl: true,
    runnable: false,
    honorsSkipRequest: false,
  },
  socketio: {
    label: 'Socket.IO',
    commandLabel: 'New Socket.IO request',
    chip: 'SOCKETIO',
    carriesUrl: true,
    runnable: false,
    honorsSkipRequest: false,
  },
  sse: {
    label: 'SSE',
    commandLabel: 'New SSE request',
    chip: 'SSE',
    carriesUrl: true,
    runnable: true,
    honorsSkipRequest: true,
  },
  mcp: {
    label: 'MCP',
    commandLabel: 'New MCP request',
    chip: 'MCP',
    carriesUrl: true,
    runnable: true,
    honorsSkipRequest: true,
  },
  kafka: {
    label: 'Kafka',
    commandLabel: 'New Kafka request',
    chip: 'KAFKA',
    desktopOnly: true,
    capability: 'kafka.basic',
    carriesUrl: false,
    runnable: false,
    honorsSkipRequest: false,
  },
  mqtt: {
    label: 'MQTT',
    commandLabel: 'New MQTT request',
    chip: 'MQTT',
    desktopOnly: true,
    capability: 'mqtt.basic',
    carriesUrl: false,
    // Connection-based like Kafka: its registry `runRequest` throws, and saved
    // MQTT presets are skipped before dispatch (`flattenRunnables`).
    runnable: false,
    honorsSkipRequest: false,
  },
};

/** Modes in new-request menu order (the `MODE_DESCRIPTORS` key order). */
export const MODES_IN_MENU_ORDER = Object.keys(MODE_DESCRIPTORS) as RequestMode[];

/**
 * Modes in command-palette "New" group order — the same single order as the
 * menus, so the palette, "+" picker, empty state and welcome screen agree.
 */
export const MODES_IN_COMMAND_ORDER: readonly RequestMode[] = MODES_IN_MENU_ORDER;

/**
 * Collection-run traits for a Request's protocol id. A protocol with no mode
 * entry reads as runnable and not honouring skipRequest: the runner's own
 * unknown-protocol check handles it.
 */
export function protocolRunTraits(
  protocolId: string
): Pick<ModeDescriptor, 'runnable' | 'honorsSkipRequest'> {
  return Object.hasOwn(MODE_DESCRIPTORS, protocolId)
    ? MODE_DESCRIPTORS[protocolId as RequestMode]
    : { runnable: true, honorsSkipRequest: false };
}
