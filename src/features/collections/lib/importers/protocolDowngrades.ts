import type { InsomniaV5Item } from '@/types';

/**
 * Lossy protocol conversions on import (#909). Insomnia and Bruno can hold
 * gRPC / WebSocket requests that Restura's importers model as HTTP; every
 * such item is reported by name so nothing changes protocol silently.
 */

/** Most item names a lossy-conversion message lists before "and N more". */
export const MAX_LISTED_NAMES = 8;

/** `"A", "B", "C" and 4 more` — bounded so a large collection stays readable. */
export function listNames(names: readonly string[], max = MAX_LISTED_NAMES): string {
  const shown = names
    .slice(0, max)
    .map((name) => `"${name}"`)
    .join(', ');
  const rest = names.length - max;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

/** One import warning per source format + protocol, naming every item. */
export interface ProtocolDowngradeWarning {
  kind: 'protocol-downgraded';
  /** Source format, e.g. "Insomnia" or "Bruno". */
  format: string;
  /** Display protocol, e.g. "gRPC" or "WebSocket". */
  protocol: string;
  requestNames: string[];
}

export function describeProtocolDowngrade(warning: ProtocolDowngradeWarning): string {
  const count = warning.requestNames.length;
  const subject = `${count} ${warning.protocol} request${count === 1 ? '' : 's'} from ${warning.format} ${count === 1 ? 'was' : 'were'}`;
  return `${subject} imported as HTTP (protocol-specific data was dropped): ${listNames(warning.requestNames)}`;
}

const PROTOCOL_LABELS: Record<string, string> = {
  grpc: 'gRPC',
  ws: 'WebSocket',
  websocket: 'WebSocket',
};

/** A per-item downgrade; {@link mergeProtocolDowngrades} folds them together. */
export function protocolDowngrade(
  format: string,
  protocol: string,
  requestName: string
): ProtocolDowngradeWarning {
  return {
    kind: 'protocol-downgraded',
    format,
    protocol: PROTOCOL_LABELS[protocol.toLowerCase()] ?? protocol,
    requestNames: [requestName],
  };
}

/**
 * Fold downgrade warnings that share format and protocol into the
 * first one, so the review lists "3 gRPC requests …: A, B, C" once instead
 * of three near-identical lines. Other warnings keep their order.
 */
export function mergeProtocolDowngrades<T extends { kind: string }>(warnings: T[]): T[] {
  const merged = new Map<string, ProtocolDowngradeWarning>();
  const out: T[] = [];
  for (const warning of warnings) {
    if (warning.kind !== 'protocol-downgraded') {
      out.push(warning);
      continue;
    }
    const downgrade = warning as unknown as ProtocolDowngradeWarning;
    const key = `${downgrade.format}\u0000${downgrade.protocol}`;
    const existing = merged.get(key);
    if (existing) {
      existing.requestNames.push(...downgrade.requestNames);
      continue;
    }
    const copy = { ...downgrade, requestNames: [...downgrade.requestNames] };
    merged.set(key, copy);
    out.push(copy as unknown as T);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Insomnia
// ---------------------------------------------------------------------------

const INSOMNIA_V4_PROTOCOLS: Record<string, string> = {
  grpc_request: 'gRPC',
  websocket_request: 'WebSocket',
};

/** v4 `_type` of a request that Restura imports as HTTP; undefined for plain requests. */
export function insomniaV4Protocol(type: string): string | undefined {
  return INSOMNIA_V4_PROTOCOLS[type];
}

/**
 * A v5 node's protocol when it is not HTTP. Insomnia v5 has no type field on
 * items: gRPC requests carry `protoFileId` / `protoMethodName` (and a `greq_`
 * id), WebSocket requests a `ws-req_` id and a `ws://` / `wss://` URL.
 */
export function insomniaV5Protocol(item: InsomniaV5Item): string | undefined {
  const id = typeof item.meta?.id === 'string' ? item.meta.id : '';
  const fields = item as Record<string, unknown>;
  if (id.startsWith('greq_') || 'protoMethodName' in fields || 'protoFileId' in fields)
    return 'gRPC';
  if (id.startsWith('ws-req_') || /^wss?:\/\//i.test(item.url ?? '')) return 'WebSocket';
  return undefined;
}

/** Downgrade warnings for every gRPC / WebSocket node in a v5 tree. */
export function insomniaV5Downgrades(items: readonly InsomniaV5Item[]): ProtocolDowngradeWarning[] {
  const found: ProtocolDowngradeWarning[] = [];
  const walk = (nodes: readonly InsomniaV5Item[]) => {
    for (const node of nodes) {
      if (Array.isArray(node.children)) {
        walk(node.children);
        continue;
      }
      const protocol = insomniaV5Protocol(node);
      if (protocol)
        found.push(protocolDowngrade('Insomnia', protocol, node.name || 'Unnamed Request'));
    }
  };
  walk(items);
  return mergeProtocolDowngrades(found);
}

/**
 * The v4 resources imported as requests: plain `request`s plus gRPC /
 * WebSocket ones, which import as HTTP and are named in a warning.
 */
export function insomniaV4Requests<T extends { _type: string; name?: string }>(
  resources: readonly T[],
  warnings: { push(...items: ProtocolDowngradeWarning[]): unknown }
): T[] {
  const requests = resources.filter(
    (resource) => resource._type === 'request' || insomniaV4Protocol(resource._type)
  );
  const downgraded = requests.flatMap((resource) => {
    const protocol = insomniaV4Protocol(resource._type);
    return protocol
      ? [protocolDowngrade('Insomnia', protocol, resource.name || 'Unnamed Request')]
      : [];
  });
  warnings.push(...mergeProtocolDowngrades(downgraded));
  return requests;
}
