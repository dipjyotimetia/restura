import { redactBody, redactHeaders } from '@shared/protocol/ai/redaction';
import { compactRunForStorage } from '../store/useEvalRunStore';
import type { EvalRun } from '../types';
import type { AiLabReportEnvelope } from './reportEnvelope';

export const MAX_AGENT_REPORT_BYTES = 2 * 1024 * 1024;
export const MAX_AGENT_REPORT_COUNT = 20;
export const MAX_AGENT_REPORT_TOTAL_BYTES = 20 * 1024 * 1024;
export const MAX_EVAL_REPORT_COUNT = 50;
export const MAX_EVAL_REPORT_TOTAL_BYTES = 50 * 1024 * 1024;
/** Matches the Arena history cap in useArenaStore. */
export const MAX_ARENA_REPORT_COUNT = 30;
export const MAX_ARENA_REPORT_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_CONTENT_CHARS = 64 * 1024;
const AGGRESSIVE_CONTENT_CHARS = 4 * 1024;
const SENSITIVE_KEY = new Set([
  'authorization',
  'cookie',
  'setcookie',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'clientsecret',
  'password',
  'passphrase',
  'apikey',
  'xapikey',
]);

export class AgentReportTooLargeError extends Error {
  constructor() {
    super('Sanitized agent report exceeds the 2 MiB persistence limit');
    this.name = 'AgentReportTooLargeError';
  }
}

export function sanitizeAgentSuiteReportForPersistence(
  envelope: Extract<AiLabReportEnvelope, { kind: 'agent-suite' }>
): Extract<AiLabReportEnvelope, { kind: 'agent-suite' }> {
  const sanitized = sanitizeAgentSuiteReportForExport(envelope);
  if (serializedBytes(sanitized) > MAX_AGENT_REPORT_BYTES) throw new AgentReportTooLargeError();
  return sanitized;
}

/**
 * Same redaction and truncation as persistence, without the size gate, so the
 * user can still export a report that is too large to store.
 */
export function sanitizeAgentSuiteReportForExport(
  envelope: Extract<AiLabReportEnvelope, { kind: 'agent-suite' }>
): Extract<AiLabReportEnvelope, { kind: 'agent-suite' }> {
  let sanitized = sanitizeValue(envelope, MAX_CONTENT_CHARS) as typeof envelope;
  if (serializedBytes(sanitized) > MAX_AGENT_REPORT_BYTES) {
    sanitized = sanitizeValue(sanitized, AGGRESSIVE_CONTENT_CHARS) as typeof envelope;
  }
  return sanitized;
}

/**
 * Arena payloads are model keys and match outcomes; only the per-match error
 * text can carry provider detail (URLs, echoed keys), so it goes through the
 * same redaction as agent reports.
 */
export function sanitizeArenaReportForPersistence(
  envelope: Extract<AiLabReportEnvelope, { kind: 'arena' }>
): Extract<AiLabReportEnvelope, { kind: 'arena' }> {
  return sanitizeValue(envelope, AGGRESSIVE_CONTENT_CHARS) as typeof envelope;
}

/**
 * Eval reports carry model output and, for `http-exec` targets, upstream
 * response bodies that can hold tokens (`access_token`, cookies, signed URLs).
 * Compact to the storage budgets first (bounded size), then run the same
 * redaction as agent reports. Used for persisted reports and the pending
 * live fallback alike.
 */
export function sanitizeEvalReportForPersistence(
  envelope: Extract<AiLabReportEnvelope, { kind: 'eval' }>
): Extract<AiLabReportEnvelope, { kind: 'eval' }> {
  return sanitizeValue(
    { ...envelope, payload: compactRunForStorage(envelope.payload) },
    MAX_CONTENT_CHARS
  ) as typeof envelope;
}

/** Compacted, redacted copy of an eval run for CSV / JSON / Markdown export. */
export function sanitizeEvalRunForExport(run: EvalRun): EvalRun {
  return sanitizeValue(compactRunForStorage(run), MAX_CONTENT_CHARS) as EvalRun;
}

/**
 * Thrown by `saveRunReport` when the report being saved does not survive
 * retention (it alone exceeds its kind's byte budget, or is older than every
 * retained report). The caller keeps its pending copy instead of linking to a
 * report that was never stored.
 */
export class ReportNotRetainedError extends Error {
  constructor() {
    super('The report exceeds the storage budget and was not saved');
    this.name = 'ReportNotRetainedError';
  }
}

/** The persisted form of any report kind: compacted (eval) and redacted. */
export function sanitizeReportForPersistence(report: AiLabReportEnvelope): AiLabReportEnvelope {
  if (report.kind === 'agent-suite') return sanitizeAgentSuiteReportForPersistence(report);
  if (report.kind === 'arena') return sanitizeArenaReportForPersistence(report);
  return sanitizeEvalReportForPersistence(report);
}

/**
 * Sanitize `report`, add it to `existing` and apply retention. Throws
 * ReportNotRetainedError when retention drops the report being saved (over its
 * kind's byte budget), so `saveRunReport` fails instead of reporting success
 * for a report the UI would then link to but that was never stored.
 */
export function retainSavedReport(
  existing: Record<string, AiLabReportEnvelope>,
  report: AiLabReportEnvelope,
  limits: Partial<ReportRetentionLimits> = {}
): Record<string, AiLabReportEnvelope> {
  const safe = sanitizeReportForPersistence(report);
  const reports = retainAgentReports({ ...existing, [safe.id]: safe }, limits);
  if (!(safe.id in reports)) throw new ReportNotRetainedError();
  return reports;
}

export interface ReportRetentionLimits {
  agentCount: number;
  agentBytes: number;
  evalCount: number;
  evalBytes: number;
  arenaCount: number;
  arenaBytes: number;
}

const DEFAULT_RETENTION: ReportRetentionLimits = {
  agentCount: MAX_AGENT_REPORT_COUNT,
  agentBytes: MAX_AGENT_REPORT_TOTAL_BYTES,
  evalCount: MAX_EVAL_REPORT_COUNT,
  evalBytes: MAX_EVAL_REPORT_TOTAL_BYTES,
  arenaCount: MAX_ARENA_REPORT_COUNT,
  arenaBytes: MAX_ARENA_REPORT_TOTAL_BYTES,
};

/** Newest-first within a count and byte budget; evicts older reports deterministically. */
function retainNewest(
  reports: AiLabReportEnvelope[],
  maxCount: number,
  maxBytes: number
): AiLabReportEnvelope[] {
  const ordered = [...reports].sort(
    (left, right) => right.startedAt - left.startedAt || left.id.localeCompare(right.id)
  );
  const retained: AiLabReportEnvelope[] = [];
  let bytes = 0;
  for (const report of ordered) {
    const size = serializedBytes(report);
    if (retained.length >= maxCount || bytes + size > maxBytes) continue;
    retained.push(report);
    bytes += size;
  }
  return retained;
}

/**
 * Bound the persisted `runReports` blob (rewritten in full on every save) by
 * count and size, separately for agent, eval and arena reports. Eviction is permanent;
 * eval runs also live in useEvalRunStore until its own cap prunes them.
 */
export function retainAgentReports(
  reports: Record<string, AiLabReportEnvelope>,
  limits: Partial<ReportRetentionLimits> = {}
): Record<string, AiLabReportEnvelope> {
  const cap = { ...DEFAULT_RETENTION, ...limits };
  const all = Object.values(reports);
  const evalReports = retainNewest(
    all.filter((report) => report.kind === 'eval'),
    cap.evalCount,
    cap.evalBytes
  );
  const agentReports = retainNewest(
    all.filter((report) => report.kind === 'agent-suite'),
    cap.agentCount,
    cap.agentBytes
  );
  const arenaReports = retainNewest(
    all.filter((report) => report.kind === 'arena'),
    cap.arenaCount,
    cap.arenaBytes
  );
  return Object.fromEntries(
    [...evalReports, ...agentReports, ...arenaReports].map((report) => [report.id, report])
  );
}

function sanitizeValue(value: unknown, maxChars: number, key = ''): unknown {
  if (SENSITIVE_KEY.has(key.replace(/[-_\s]/g, '').toLowerCase())) return '[REDACTED]';
  if (typeof value === 'string') {
    return sanitizeString(key.toLowerCase() === 'uri' ? sanitizeUri(value) : value, maxChars);
  }
  if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, maxChars));
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  if (/headers/i.test(key)) {
    const strings = Object.fromEntries(
      Object.entries(object).map(([name, candidate]) => [name, String(candidate)])
    );
    return redactHeaders(strings, 'default');
  }
  return Object.fromEntries(
    Object.entries(object).map(([childKey, child]) => [
      childKey,
      sanitizeValue(child, maxChars, childKey),
    ])
  );
}

function sanitizeString(value: string, maxChars: number): string {
  let sanitized = redactBody(redactUrl(value), 'default');
  if (sanitized.length > maxChars) {
    const removed = sanitized.length - maxChars;
    sanitized = `${sanitized.slice(0, maxChars)}\n[TRUNCATED ${removed} CHARS]`;
  }
  return sanitized;
}

function redactUrl(value: string): string {
  return value.replace(/https?:\/\/[^\s"']+/gi, (candidate) => {
    try {
      return redactParsedUrl(new URL(candidate));
    } catch {
      return candidate;
    }
  });
}

function sanitizeUri(value: string): string {
  // Scheme classification must not be bypassable with JSON-valid whitespace or
  // control prefixes. Strip only the prefix; the classified URI sanitizer then
  // either parses the web URL or discards the opaque payload entirely.
  const normalized = value.replace(/^[\s\p{C}]+/u, '');
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(normalized);
  if (!schemeMatch) return redactUrl(normalized);
  const scheme = schemeMatch[1]!.toLowerCase();

  if (scheme === 'http' || scheme === 'https') {
    try {
      return redactParsedUrl(new URL(normalized));
    } catch {
      return `${scheme}:[REDACTED INVALID URI]`;
    }
  }
  if (scheme === 'data') {
    const comma = normalized.indexOf(',');
    if (comma < 0) return 'data:[REDACTED INVALID URI]';
    const metadata = normalized.slice(normalized.indexOf(':') + 1, comma);
    const mediaType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+/i.exec(metadata)?.[0] ?? '';
    const base64 = /(?:^|;)base64(?:;|$)/i.test(metadata) ? ';base64' : '';
    return `data:${mediaType}${base64},[REDACTED]`;
  }
  if (scheme === 'blob') return '[REDACTED BLOB URI]';

  // Non-web URI schemes may place credentials in an opaque path where URL
  // parsing cannot distinguish identity from secret material. Preserve only
  // the scheme so persisted/exported reports remain honest about redaction.
  return `${scheme}:[REDACTED]`;
}

function redactParsedUrl(url: URL): string {
  url.username = '';
  url.password = '';
  url.hash = '';
  url.search = '';
  return url.toString();
}

function serializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
