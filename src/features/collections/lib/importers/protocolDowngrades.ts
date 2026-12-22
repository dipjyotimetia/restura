/**
 * Lossy protocol conversions on import (#909). gRPC and WebSocket requests
 * from Insomnia and Bruno import natively; a request kind an importer still
 * models as HTTP (Insomnia Socket.IO, an unknown Bruno type) is reported by
 * name so nothing changes protocol silently.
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
  socketio: 'Socket.IO',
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

function isProtocolDowngrade(warning: { kind: string }): warning is ProtocolDowngradeWarning {
  return warning.kind === 'protocol-downgraded';
}

/**
 * Fold downgrade warnings that share format and protocol into the
 * first one, so the review lists "3 gRPC requests …: A, B, C" once instead
 * of three near-identical lines. Other warnings keep their order.
 */
export function mergeProtocolDowngrades<T extends { kind: string }>(
  warnings: ReadonlyArray<T | ProtocolDowngradeWarning>
): Array<T | ProtocolDowngradeWarning> {
  const merged = new Map<string, ProtocolDowngradeWarning>();
  const out: Array<T | ProtocolDowngradeWarning> = [];
  for (const warning of warnings) {
    if (!isProtocolDowngrade(warning)) {
      out.push(warning);
      continue;
    }
    const key = `${warning.format}\u0000${warning.protocol}`;
    const existing = merged.get(key);
    if (existing) {
      existing.requestNames.push(...warning.requestNames);
      continue;
    }
    const copy = { ...warning, requestNames: [...warning.requestNames] };
    merged.set(key, copy);
    out.push(copy);
  }
  return out;
}
