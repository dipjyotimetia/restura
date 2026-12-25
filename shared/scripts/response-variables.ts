/**
 * Response variables: set a variable from a response with an expression instead
 * of a test script (`token` = `res.body.token`). The same feature as Bruno's
 * post-response variables and OpenCollection's `set-variable` actions, so an
 * expression is JavaScript over `res`.
 *
 * Every expression is its own run of the QuickJS script sandbox, with NO variables
 * and no host bridges: it can read the response and nothing else, and a typo in
 * one never stops the others or the test script.
 */
import type { ResponseVariable, ResponseVariableOutcome } from '../types/scripts';
import { activeResponseVariables } from './response-variable-rows';
import type { RunScript } from './run-script';
import type { ScriptContext, ScriptResult } from './script-executor-types';

/**
 * Sandbox source. The result leaves through the two mutation maps of this private
 * executor: collection = the value, environment = why it was not set. The host
 * maps it onto the real scope. A trailing `;` is allowed, as in Bruno.
 *
 * `res(path)` walks `a.b[0].c`; a property read on a list maps over its items and
 * `..name` searches at any depth, as in Bruno's response query.
 */
function sandboxSource(expression: string): string {
  return `(() => {
  const raw = response.body;
  let body = raw;
  if (typeof raw === 'string') { try { body = JSON.parse(raw); } catch { body = raw; } }
  const headers = {};
  for (const key of Object.keys(response.headers)) headers[key.toLowerCase()] = response.headers[key];
  const tidy = (list) => {
    const flat = list.flat(Infinity).filter((v) => v !== undefined && v !== null);
    return flat.length > 0 ? flat : undefined;
  };
  const read = (source, key, deep) => {
    if (source === null || typeof source !== 'object') return undefined;
    if (Array.isArray(source)) return tidy(source.map((item) => read(item, key, deep)));
    const own = Object.hasOwn(source, key) ? source[key] : undefined;
    if (!deep) return own;
    const nested = Object.keys(source).filter((k) => k !== key).map((k) => read(source[k], key, true));
    return tidy([own, ...nested]);
  };
  const query = (path) => {
    const tokens = String(path).replace(/\\s+/g, '').match(/\\.\\.|\\.|\\[\\d+\\]|[^.[\\]]+|[[\\]]/g) || [];
    let value = body;
    let deep = false;
    for (const token of tokens) {
      if (token === '.') continue;
      if (token === '..') { deep = true; continue; }
      if (token === '[' || token === ']' || token === '?') throw new Error('unsupported query "' + path + '"');
      const index = /^\\[(\\d+)\\]$/.exec(token);
      value = index ? (value === undefined || value === null ? undefined : value[Number(index[1])]) : read(value, token, deep);
      deep = false;
    }
    return value;
  };
  const res = (path) => query(path);
  Object.assign(res, {
    status: response.status,
    statusText: response.statusText,
    headers,
    body,
    responseTime: response.time,
    getStatus: () => response.status,
    getStatusText: () => response.statusText,
    getHeader: (name) => headers[String(name).toLowerCase()],
    getHeaders: () => headers,
    getBody: () => body,
    getResponseTime: () => response.time,
  });
  const value = (${expression.replace(/;\s*$/, '')}
  );
  if (value === undefined || value === null) {
    rs.environment.set('error', 'the expression found no value');
  } else if (typeof value === 'function' || typeof value === 'symbol' || typeof value.then === 'function') {
    rs.environment.set('error', 'the expression must return a plain value');
  } else {
    rs.collectionVariables.set('value', typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
})();`;
}

/** The error with its line counted in the expression, which is wrapped to run; none for one line. */
function inExpressionLines(error: string, script: string, expression: string): string {
  const linesBefore = script.slice(0, script.indexOf(expression)).split('\n').length - 1;
  return error.replace(/ \(line (\d+)\)$/, (_, line: string) => {
    const own = Number(line) - linesBefore;
    const inside = expression.includes('\n') && own >= 1 && own <= expression.split('\n').length;
    return inside ? ` (line ${own})` : '';
  });
}

export interface ResponseVariableWrites {
  outcomes: ResponseVariableOutcome[];
  /** Every value set, whatever its scope: what the test script and later requests read. */
  all: Record<string, string>;
  request: Record<string, string>;
  runtime: Record<string, string>;
  environment: Record<string, string>;
  collection: Record<string, string>;
  logs: ScriptResult['logs'];
}

/**
 * Evaluate `rows` against `response`. A row that finds nothing or throws leaves
 * its variable as it was and is reported by name; the value is never logged.
 * `undefined` when there is nothing to do, including a send with no answer.
 */
export async function evaluateResponseVariables(
  rows: readonly ResponseVariable[] | undefined,
  response: ScriptContext['response'],
  runScript: RunScript,
  signal?: AbortSignal
): Promise<ResponseVariableWrites | undefined> {
  const active = activeResponseVariables(rows);
  // Status 0: no answer (its body is the error text). gRPC never comes here.
  if (active.length === 0 || !response || response.status === 0) return undefined;

  const writes: ResponseVariableWrites = {
    outcomes: [],
    all: {},
    request: {},
    runtime: {},
    environment: {},
    collection: {},
    logs: [],
  };
  for (const row of active) {
    const name = row.name.trim();
    const script = sandboxSource(row.expression);
    const run = await runScript({
      options: { envVars: {}, libraries: false },
      script,
      context: { response },
      signal,
    });
    const value = run.collectionMutations?.value;
    if (typeof value === 'string') {
      writes.all[name] = value;
      // Of two rows that keep the same name, the later one says where.
      if (row.scope !== 'request') {
        for (const scope of ['runtime', 'environment', 'collection'] as const)
          delete writes[scope][name];
      }
      writes[row.scope][name] = value;
      writes.outcomes.push({ id: row.id, name, scope: row.scope, set: true });
      continue;
    }
    const error =
      run.environmentMutations?.error ??
      (run.errors[0] === undefined
        ? 'the expression did not finish'
        : inExpressionLines(run.errors[0], script, row.expression));
    writes.outcomes.push({ id: row.id, name, scope: row.scope, set: false, error });
    writes.logs.push({
      type: 'warn',
      message: `Response variable "${name}" was not set: ${error}`,
      timestamp: Date.now(),
    });
  }
  return writes;
}
