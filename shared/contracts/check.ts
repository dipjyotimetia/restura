/**
 * Contract check — one HTTP exchange against a loaded OpenAPI spec.
 *
 * The single entry point every host calls (renderer send + collection runner,
 * CLI runner), so the same fixture yields the same violation paths everywhere.
 * Pure: no DOM, no Node-only APIs.
 */
import { findOperationById, matchOperation, type OperationMatch } from './operationMatcher';
import type { LoadedContract } from './spec';
import { validateResponse } from './validator';

export interface ContractViolation {
  /** JSON Pointer into the response body (`/headers/<name>` for headers, '' for the whole response). */
  path: string;
  message: string;
  /** JSON Schema keyword or check that failed (`required`, `status`, `required-header`, ...). */
  keyword?: string;
}

export interface ContractCheck {
  /** `skipped`: nothing was validated (see `reason`); never a failure. */
  status: 'pass' | 'fail' | 'skipped';
  operationId?: string;
  pathTemplate?: string;
  matchedResponseKey?: string | null;
  violations: ContractViolation[];
  reason?: string;
}

export interface CheckExchangeArgs {
  contract: LoadedContract;
  method: string;
  /** The URL as sent (variables already substituted). */
  url: string;
  /** `request.contractRef.operationId`: pins the operation instead of matching by method + URL. */
  operationId?: string | undefined;
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  bodyEncoding?: 'base64' | undefined;
}

/**
 * The path of a sent URL for a human-readable reason: no scheme, host,
 * userinfo, query or fragment. `args.url` has variables substituted, and
 * reasons land in reports and persisted run results, so resolved values in
 * the authority or query must not travel with them.
 */
export function pathForReason(url: string): string {
  let rest = url.trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(rest);
  if (scheme) {
    rest = rest.slice(scheme[0].length);
    const slash = rest.indexOf('/');
    rest = slash === -1 ? '/' : rest.slice(slash);
  }
  const cut = rest.search(/[?#]/);
  if (cut !== -1) rest = rest.slice(0, cut);
  return rest === '' ? '/' : rest;
}

function flattenHeaders(headers: CheckExchangeArgs['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

export async function checkExchange(args: CheckExchangeArgs): Promise<ContractCheck> {
  const { contract } = args;
  if (args.status === 0) {
    return { status: 'skipped', violations: [], reason: 'No response was received' };
  }
  let match: OperationMatch | null;
  if (args.operationId) {
    match = findOperationById(contract.spec, args.operationId);
    if (!match) {
      return {
        status: 'fail',
        operationId: args.operationId,
        violations: [
          {
            path: '',
            message: `contractRef operation "${args.operationId}" is not in the attached spec`,
            keyword: 'contract-ref',
          },
        ],
      };
    }
  } else {
    match = matchOperation(contract.spec, args.method, args.url);
    if (!match) {
      return {
        status: 'skipped',
        violations: [],
        reason: `No operation in the spec matches ${args.method.toUpperCase()} ${pathForReason(args.url)}`,
      };
    }
  }
  if (args.bodyEncoding === 'base64') {
    return {
      status: 'skipped',
      operationId: match.operationId,
      pathTemplate: match.pathTemplate,
      violations: [],
      reason: 'Binary response bodies are not validated',
    };
  }

  const headers = flattenHeaders(args.headers);
  const result = await validateResponse({
    match,
    schemaDialect: contract.schemaDialect,
    status: args.status,
    headers,
    body: args.body,
    ...(headers['content-type'] !== undefined ? { contentType: headers['content-type'] } : {}),
  });
  return {
    status: result.valid ? 'pass' : 'fail',
    operationId: match.operationId,
    pathTemplate: match.pathTemplate,
    matchedResponseKey: result.matchedResponseKey,
    violations: result.errors.map((e) => ({
      path: e.path,
      message: e.message,
      ...(e.keyword !== undefined ? { keyword: e.keyword } : {}),
    })),
  };
}

/** One line per violation, `path: message`, for run logs and JUnit bodies. */
export function formatViolations(violations: readonly ContractViolation[]): string {
  return violations.map((v) => `${v.path || '/'}: ${v.message}`).join('\n');
}
