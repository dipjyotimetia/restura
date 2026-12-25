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
  'HTTP' | 'GRPC' | 'WS' | 'GQL' | 'MCP' | 'SSE' | 'KAFKA' | 'MQTT' | 'SOCKETIO';

// Each protocol maps to a Spatial Depth color token (defined in globals.css
// @theme). Single source of truth — the chip never hardcodes a color.
// The label is the colour-independent cue (WCAG 1.4.1); the glyph is for menus
// (ProtoGlyph) that already spell the protocol out.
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
  /** `sm` (lists) keeps the fixed column of the `sm` MethodChip, so names line up in a mixed list. */
  size?: 'sm' | 'md';
  ref?: React.Ref<HTMLSpanElement>;
}

/** The protocol's short name in its colour. The name carries the meaning; there is no fill or glyph to repeat it. */
export function ProtoChip({
  protocol,
  size = 'md',
  className,
  style,
  ref,
  ...props
}: ProtoChipProps) {
  const { token, label } = protoStyles[normalizeProtocol(protocol)];
  return (
    <span
      ref={ref}
      className={cn(
        'inline-flex h-5 items-center font-mono font-bold text-sp-10',
        size === 'sm' && 'min-w-9',
        className
      )}
      style={{ color: `var(${token})`, ...style }}
      {...props}
    >
      {label}
    </span>
  );
}
ProtoChip.displayName = 'ProtoChip';

/**
 * The protocol glyph alone, in its protocol colour — for rows that already
 * name the protocol in text (the new-request menu), where a chip would repeat it.
 */
export function ProtoGlyph({ protocol, className }: { protocol: string; className?: string }) {
  const { token, icon: Glyph } = protoStyles[normalizeProtocol(protocol)];
  return (
    <Glyph
      aria-hidden="true"
      className={cn('size-3.5 shrink-0', className)}
      strokeWidth={2.25}
      style={{ color: `var(${token})` }}
    />
  );
}
ProtoGlyph.displayName = 'ProtoGlyph';
