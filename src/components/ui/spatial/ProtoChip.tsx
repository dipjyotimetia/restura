import {
  ArrowLeftRight,
  Bot,
  Braces,
  Cable,
  Globe,
  Layers,
  type LucideIcon,
  RadioTower,
  Rss,
  Server,
} from 'lucide-react';
import type * as React from 'react';
import { cn } from '@/lib/shared/utils';

export type ProtocolName =
  | 'HTTP'
  | 'GRPC'
  | 'WS'
  | 'GQL'
  | 'MCP'
  | 'SSE'
  | 'KAFKA'
  | 'MQTT'
  | 'SOCKETIO';

// Each protocol maps to a Spatial Depth color token (defined in globals.css
// @theme). Single source of truth — the chip never hardcodes a color.
// The glyph is a second, colour-independent cue (WCAG 1.4.1) so protocols stay
// distinguishable for colour-blind users and in greyscale.
const protoStyles: Record<ProtocolName, { token: string; label: string; icon: LucideIcon }> = {
  HTTP: { token: '--color-proto-http', label: 'HTTP', icon: Globe },
  GRPC: { token: '--color-proto-grpc', label: 'gRPC', icon: Server },
  WS: { token: '--color-proto-ws', label: 'WS', icon: ArrowLeftRight },
  GQL: { token: '--color-proto-gql', label: 'GQL', icon: Braces },
  MCP: { token: '--color-proto-mcp', label: 'MCP', icon: Bot },
  SSE: { token: '--color-proto-sse', label: 'SSE', icon: Rss },
  KAFKA: { token: '--color-proto-kafka', label: 'Kafka', icon: Layers },
  MQTT: { token: '--color-proto-mqtt', label: 'MQTT', icon: RadioTower },
  SOCKETIO: { token: '--color-proto-socketio', label: 'IO', icon: Cable },
};

/** Short display label for a protocol (`websocket` → "WS", `kafka` → "Kafka"). */
export function protocolLabel(protocol: string): string {
  return protoStyles[normalizeProtocol(protocol)].label;
}

/** True when `p` names one of the 9 protocols (so ProtoChip won't fall back to HTTP). */
export function isKnownProtocol(p: string): boolean {
  const u = p.toUpperCase();
  return u === 'GRAPHQL' || u === 'WEBSOCKET' || u === 'SOCKET.IO' || u in protoStyles;
}

export function normalizeProtocol(p: string): ProtocolName {
  const u = p.toUpperCase();
  if (u === 'GRAPHQL') return 'GQL';
  if (u === 'WEBSOCKET') return 'WS';
  if (u === 'SOCKET.IO' || u === 'SOCKETIO') return 'SOCKETIO';
  if (u in protoStyles) return u as ProtocolName;
  return 'HTTP';
}

export interface ProtoChipProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
  protocol: string;
  /** Show the protocol glyph before the label. Defaults to true. */
  icon?: boolean;
  ref?: React.Ref<HTMLSpanElement>;
}

export function ProtoChip({
  protocol,
  icon = true,
  className,
  style,
  ref,
  ...props
}: ProtoChipProps) {
  const key = normalizeProtocol(protocol);
  const { token, label, icon: Glyph } = protoStyles[key];
  return (
    <span
      ref={ref}
      className={cn(
        'inline-flex items-center gap-0.5 h-5 px-1.5 font-mono font-bold uppercase text-sp-10 rounded-sp-chip',
        className
      )}
      style={{
        // Tinted toward the text colour so the small label keeps 4.5:1 on its
        // own tint (pure accent tones measured 3.9:1 on dark), in both themes.
        color: `color-mix(in srgb, var(${token}) 75%, var(--sp-text))`,
        background: `color-mix(in srgb, var(${token}) 12%, transparent)`,
        ...style,
      }}
      {...props}
    >
      {icon && <Glyph aria-hidden="true" className="size-2.5 shrink-0" strokeWidth={2.5} />}
      {label}
    </span>
  );
}
ProtoChip.displayName = 'ProtoChip';
