import { checkHttpMethod } from '@shared/protocol/http-method';
import type { Collection, Environment, HttpMethod } from '@/types';
import { describeProtocolDowngrade, type ProtocolDowngradeWarning } from './protocolDowngrades';

/**
 * A non-fatal observation from an importer. The collection is still usable;
 * these surface in the UI so users know what was lost or downgraded.
 */
export type ImportWarning =
  | { kind: 'unrecognized-body'; requestName: string }
  | { kind: 'unrecognized-script-type'; scriptType: string; requestName: string }
  | { kind: 'unsupported-auth'; authType: string; requestName: string }
  | { kind: 'unsupported-method'; method: string; requestName: string }
  | { kind: 'unknown-dynamic-var'; varName: string; count: number }
  | { kind: 'bruno-syntax'; pattern: string; requestName: string }
  | { kind: 'platform-unsupported'; feature: string; requestName: string }
  | { kind: 'schema-version'; format: string; version: string; note: string }
  | { kind: 'har-cookies-discarded'; requestName: string }
  | { kind: 'har-redirect'; requestName: string; status: number }
  | { kind: 'har-response-discarded'; requestName: string }
  | { kind: 'har-entry-discarded'; entry: string; reason: string }
  | { kind: 'har-field-discarded'; requestName: string; field: string }
  | { kind: 'har-lossy-body'; requestName: string; detail: string }
  | { kind: 'unsupported-option'; option: string }
  | { kind: 'unresolved-file'; option: string; path: string }
  /** A source construct with no Restura model, kept in a passthrough sidecar (e.g. `_postman`). */
  | { kind: 'unmodelled-construct'; construct: string; requestName: string; detail: string }
  /** An imported setting that weakens transport security (e.g. TLS verification off). */
  | { kind: 'security-downgrade'; setting: string; requestName: string; detail: string }
  /** gRPC / WebSocket requests imported as HTTP, listed by name (#909). */
  | ProtocolDowngradeWarning;

/**
 * Coerce a source-format method string into a sendable `HttpMethod`.
 * Known methods are upper-cased; RFC 9110 extension tokens (PURGE, PROPFIND,
 * QUERY…) are preserved verbatim (#857). Methods Restura refuses to send
 * (CONNECT/TRACE/TRACK) or non-token garbage downgrade to GET with a warning so the
 * rest of the collection still lands (partial-import philosophy).
 */
export function coerceHttpMethod(
  raw: string | undefined,
  requestName: string,
  warnings?: ImportWarning[]
): HttpMethod {
  const check = checkHttpMethod((raw ?? 'GET').trim());
  if (check.ok) return check.method;
  warnings?.push({ kind: 'unsupported-method', method: (raw ?? '').toUpperCase(), requestName });
  return 'GET';
}

/**
 * Common shape every importer returns. UI surfaces (ImportDialog) iterate
 * `warnings` and render a non-blocking review panel when any are present.
 */
export interface ImportResult {
  collection: Collection;
  /** Optional separate environments to push into useEnvironmentStore. */
  environments?: Environment[];
  warnings: ImportWarning[];
  /** Detected source format/version for the import preview (e.g. "Postman v3"). */
  sourceLabel?: string;
}

/**
 * Helper for building human-readable summaries of warnings, grouped by kind.
 * Used by ImportDialog and any future CLI/import telemetry.
 */
export function summarizeWarnings(
  warnings: ImportWarning[]
): Array<{ kind: string; count: number; sample: string }> {
  const groups = new Map<string, ImportWarning[]>();
  for (const w of warnings) {
    const arr = groups.get(w.kind) ?? [];
    arr.push(w);
    groups.set(w.kind, arr);
  }
  return Array.from(groups.entries()).map(([kind, ws]) => ({
    kind,
    count: ws.length,
    sample: describeImportWarning(ws[0]!),
  }));
}

/** One readable line per warning, naming the affected item (also used by the MCP import tool). */
export function describeImportWarning(w: ImportWarning): string {
  switch (w.kind) {
    case 'unrecognized-body':
      return `Body shape not recognized in request "${w.requestName}"`;
    case 'unrecognized-script-type':
      return `Script type "${w.scriptType}" dropped from "${w.requestName}"`;
    case 'unsupported-auth':
      return `Auth type "${w.authType}" not supported for "${w.requestName}"`;
    case 'unsupported-method':
      return `Method "${w.method}" not supported — "${w.requestName}" imported as GET`;
    case 'unknown-dynamic-var':
      return `{{$${w.varName}}} referenced ${w.count}x but not implemented`;
    case 'bruno-syntax':
      return `Bruno-specific syntax "${w.pattern}" in "${w.requestName}"`;
    case 'platform-unsupported':
      return `${w.feature} not available on this platform (request: ${w.requestName})`;
    case 'schema-version':
      return `${w.format} v${w.version}: ${w.note}`;
    case 'har-cookies-discarded':
      return `Cookies were discarded from "${w.requestName}"`;
    case 'har-redirect':
      return `Redirect (${w.status}) captured for "${w.requestName}"`;
    case 'har-response-discarded':
      return `Response content was discarded from "${w.requestName}"`;
    case 'har-entry-discarded':
      return `${w.entry} was discarded: ${w.reason}`;
    case 'har-field-discarded':
      return `${w.field} was discarded from "${w.requestName}"`;
    case 'har-lossy-body':
      return `${w.detail} in "${w.requestName}"`;
    case 'unsupported-option':
      return `cURL option "${w.option}" is not supported`;
    case 'unresolved-file':
      return `Local file "${w.path}" from ${w.option} was not read`;
    case 'unmodelled-construct':
      return `${w.detail} ("${w.requestName}")`;
    case 'security-downgrade':
      return `Security downgrade in "${w.requestName}": ${w.detail} (${w.setting})`;
    case 'protocol-downgraded':
      return describeProtocolDowngrade(w);
  }
}
