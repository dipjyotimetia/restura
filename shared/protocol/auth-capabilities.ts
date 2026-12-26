import type { AuthType } from '../types/auth';

/**
 * One table of which auth types HTTP, gRPC, SSE and WebSocket can actually
 * apply (#894). MCP keeps its own auth model and is not listed here.
 *
 * For these protocols the auth picker and the "can't apply" refusals derive
 * from it, so a protocol can never offer a type it would silently drop: either the type
 * is listed for the protocol (and every harness applies it) or the picker hides
 * it and the send path refuses an inherited one with a visible reason.
 *
 * - `http` (HTTP, GraphQL over HTTP) signs every type at the wire.
 * - `grpc` sends credentials as metadata: header types plus WSSE, whose
 *   UsernameToken is computed per call, and AWS SigV4, signed per call with an
 *   unsigned payload (#1098) — the latter only where the backend that dials
 *   the call signs it (desktop, CLI; see `grpcUnsupportedAuthMessage`).
 *   OAuth 1.0 needs the encoded URL, Digest / NTLM a challenge round-trip.
 * - `sse` and `websocket` open a bare GET / upgrade that signs nothing, so
 *   only header-shaped credentials apply.
 */
export type AuthProtocol = 'http' | 'grpc' | 'sse' | 'websocket';

export type AuthTypeGroupLabel = 'Common' | 'OAuth' | 'Enterprise';

export interface AuthTypeInfo {
  /** Label in messages ("AWS Signature auth can't be applied …"). */
  label: string;
  /** Shorter label in the picker. */
  pickerLabel: string;
  group: AuthTypeGroupLabel;
  /**
   * Exists only as a wire signature or a challenge round-trip: no static header
   * can be precomputed, so streaming connects (SSE, WebSocket) refuse it.
   */
  signAtWire: boolean;
}

/** Every auth type, in picker order. */
export const AUTH_TYPE_INFO: Readonly<Record<AuthType, AuthTypeInfo>> = {
  none: { label: 'No Auth', pickerLabel: 'No Auth', group: 'Common', signAtWire: false },
  bearer: { label: 'Bearer', pickerLabel: 'Bearer', group: 'Common', signAtWire: false },
  basic: { label: 'Basic', pickerLabel: 'Basic', group: 'Common', signAtWire: false },
  'api-key': { label: 'API Key', pickerLabel: 'API Key', group: 'Common', signAtWire: false },
  oauth2: { label: 'OAuth 2.0', pickerLabel: 'OAuth 2.0', group: 'OAuth', signAtWire: false },
  oauth1: { label: 'OAuth 1.0', pickerLabel: 'OAuth 1.0', group: 'OAuth', signAtWire: true },
  'aws-signature': {
    label: 'AWS Signature',
    pickerLabel: 'AWS Signature v4',
    group: 'Enterprise',
    signAtWire: true,
  },
  digest: { label: 'Digest', pickerLabel: 'Digest', group: 'Enterprise', signAtWire: true },
  ntlm: { label: 'NTLM', pickerLabel: 'NTLM', group: 'Enterprise', signAtWire: true },
  wsse: { label: 'WSSE', pickerLabel: 'WSSE', group: 'Enterprise', signAtWire: true },
};

const ALL_AUTH_TYPES = Object.keys(AUTH_TYPE_INFO) as AuthType[];
const HEADER_AUTH_TYPES = ALL_AUTH_TYPES.filter((type) => !AUTH_TYPE_INFO[type].signAtWire);

/** The auth types each protocol applies on every harness that supports it. */
export const AUTH_PROTOCOL_SUPPORT: Readonly<Record<AuthProtocol, ReadonlyArray<AuthType>>> = {
  http: ALL_AUTH_TYPES,
  grpc: [...HEADER_AUTH_TYPES, 'aws-signature', 'wsse'],
  sse: HEADER_AUTH_TYPES,
  websocket: HEADER_AUTH_TYPES,
};

/** True when `protocol` applies `type` (`none` and an absent type always "apply"). */
export function authTypeSupported(protocol: AuthProtocol, type: AuthType | undefined): boolean {
  return !type || AUTH_PROTOCOL_SUPPORT[protocol].includes(type);
}

/** Message label of the auth types `protocol` can't apply, keyed by type. */
export function unsupportedAuthLabels(protocol: AuthProtocol): Partial<Record<AuthType, string>> {
  const out: Partial<Record<AuthType, string>> = {};
  for (const type of ALL_AUTH_TYPES) {
    if (!authTypeSupported(protocol, type)) out[type] = AUTH_TYPE_INFO[type].label;
  }
  return out;
}

export interface AuthTypeGroupOption {
  value: AuthType;
  label: string;
}

export interface AuthTypeGroupSpec {
  label: AuthTypeGroupLabel;
  options: ReadonlyArray<AuthTypeGroupOption>;
}

/** Picker groups for `protocol`: only the types it applies, empty groups dropped. */
export function authTypeGroups(protocol: AuthProtocol): AuthTypeGroupSpec[] {
  const groups: AuthTypeGroupSpec[] = [];
  for (const type of AUTH_PROTOCOL_SUPPORT[protocol]) {
    const info = AUTH_TYPE_INFO[type];
    let group = groups.find((g) => g.label === info.group);
    if (!group) {
      group = { label: info.group, options: [] };
      groups.push(group);
    }
    group.options = [...group.options, { value: type, label: info.pickerLabel }];
  }
  return groups;
}
