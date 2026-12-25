/**
 * Arazzo runtime expressions (spec §Runtime Expressions), resolved without
 * evaluating code. Covers `$url`, `$method`, `$statusCode`, `$self`,
 * `$request.*`, `$response.*`, `$message.*` (1.1), `$inputs.*`, `$outputs.*`,
 * `$steps.*`, `$workflows.*`, `$sourceDescriptions.*` and `$components.*`,
 * plus `{$expr}` embedding in strings and Selector Objects.
 */
import { JSONPath } from 'jsonpath-plus';
import { isRecord, readKey } from '../object-keys';
import { readJsonPath } from './json-path';

export interface ArazzoHttpExchange {
  url?: string;
  method?: string;
  statusCode?: number;
  request?: {
    headers: Record<string, string>;
    query: Record<string, string>;
    path: Record<string, string>;
    body?: unknown;
  };
  response?: { headers: Record<string, string>; body?: unknown };
}

export interface ArazzoRuntimeContext extends ArazzoHttpExchange {
  message?: { headers: Record<string, string>; payload?: unknown };
  inputs: Record<string, unknown>;
  /** Outputs of the current workflow, or of the sub-workflow a step called. */
  outputs: Record<string, unknown>;
  steps: Record<string, { outputs: Record<string, unknown> }>;
  workflows: Record<
    string,
    { inputs?: Record<string, unknown>; outputs?: Record<string, unknown> }
  >;
  sourceDescriptions: Record<string, { name: string; url: string; type?: string }>;
  components?: Record<string, unknown>;
  self?: string;
}

const ROOT_PATTERN =
  /^\$(url|method|statusCode|self|request|response|message|inputs|outputs|steps|workflows|sourceDescriptions|components)(?![A-Za-z0-9_])/;

export function isRuntimeExpression(value: unknown): value is string {
  return typeof value === 'string' && ROOT_PATTERN.test(value.trim());
}

function decodePointerToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** RFC 6901 JSON Pointer lookup; `undefined` when a segment is missing. */
export function resolveJsonPointer(value: unknown, pointer: string): unknown {
  if (pointer === '') return maybeParseJson(value);
  if (!pointer.startsWith('/')) return undefined;
  let current = maybeParseJson(value);
  for (const raw of pointer.slice(1).split('/')) {
    current = readChild(current, decodePointerToken(raw));
    if (current === undefined) return undefined;
  }
  return current;
}

function readChild(value: unknown, key: string): unknown {
  if (Array.isArray(value)) {
    if (!/^(0|[1-9]\d*)$/.test(key)) return undefined;
    return value[Number(key)];
  }
  if (isRecord(value) && Object.hasOwn(value, key)) return value[key];
  return undefined;
}

function maybeParseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function headerValue(
  headers: Record<string, string> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** Splits `name#/ptr` into the name and the optional pointer. */
function splitPointer(rest: string): { head: string; pointer?: string } {
  const hash = rest.indexOf('#');
  return hash === -1
    ? { head: rest }
    : { head: rest.slice(0, hash), pointer: rest.slice(hash + 1) };
}

/**
 * Reads `name` from a map. The spec's identifier allows dots, so an exact key
 * wins; otherwise the dots are treated as nested property access.
 */
function readNamed(map: Record<string, unknown> | undefined, name: string): unknown {
  if (!map) return undefined;
  if (Object.hasOwn(map, name)) return map[name];
  let current: unknown = map;
  for (const segment of name.split('.')) {
    current = readChild(maybeParseJson(current), segment);
    if (current === undefined) return undefined;
  }
  return current;
}

/** Applies `.prop` and `[n]` accessors (used by simple conditions). */
function applyAccessors(value: unknown, accessors: string): unknown {
  let current = value;
  const pattern = /\.([^.[\]]+)|\[(\d+)\]/g;
  let consumed = 0;
  for (const match of accessors.matchAll(pattern)) {
    if (match.index !== consumed) return undefined;
    consumed += match[0].length;
    current = readChild(maybeParseJson(current), match[1] ?? match[2] ?? '');
    if (current === undefined) return undefined;
  }
  return consumed === accessors.length ? current : undefined;
}

function withPointer(value: unknown, pointer: string | undefined): unknown {
  return pointer === undefined ? value : resolveJsonPointer(value, pointer);
}

/** Resolves `body`, `body#/ptr`, `body.a[0]` against a payload. */
function readPayload(value: unknown, rest: string, keyword: 'body' | 'payload'): unknown {
  if (rest === keyword) return value;
  if (rest.startsWith(`${keyword}#`))
    return resolveJsonPointer(value, rest.slice(keyword.length + 1));
  if (rest.startsWith(`${keyword}.`) || rest.startsWith(`${keyword}[`)) {
    return applyAccessors(value, rest.slice(keyword.length));
  }
  return undefined;
}

/**
 * Resolves one runtime expression. Returns `undefined` when the expression is
 * malformed or the value is absent; never throws on data.
 */
export function evaluateRuntimeExpression(
  expression: string,
  context: ArazzoRuntimeContext
): unknown {
  const source = expression.trim();
  const root = ROOT_PATTERN.exec(source);
  if (!root) return undefined;
  const kind = root[1];
  const tail = source.slice(root[0].length);
  if (kind === 'url' || kind === 'method' || kind === 'statusCode' || kind === 'self') {
    const value =
      kind === 'url'
        ? context.url
        : kind === 'method'
          ? context.method
          : kind === 'statusCode'
            ? context.statusCode
            : context.self;
    return tail === '' ? value : undefined;
  }
  if (!tail.startsWith('.')) return undefined;
  const rest = tail.slice(1);

  if (kind === 'request' || kind === 'response' || kind === 'message') {
    const container =
      kind === 'request'
        ? context.request
        : kind === 'response'
          ? context.response
          : context.message;
    if (!container) return undefined;
    if (rest.startsWith('header.')) return headerValue(container.headers, rest.slice(7));
    if (kind === 'request' && context.request) {
      if (rest.startsWith('query.')) return context.request.query[rest.slice(6)];
      if (rest.startsWith('path.')) return context.request.path[rest.slice(5)];
    }
    if (kind === 'message') return readPayload(context.message?.payload, rest, 'payload');
    const body = kind === 'request' ? context.request?.body : context.response?.body;
    return readPayload(body, rest, 'body');
  }

  if (kind === 'inputs' || kind === 'outputs') {
    const { head, pointer } = splitPointer(rest);
    return withPointer(
      readNamed(kind === 'inputs' ? context.inputs : context.outputs, head),
      pointer
    );
  }

  if (kind === 'steps') {
    const match = /^([A-Za-z0-9_-]+)\.outputs\.(.+)$/.exec(rest);
    if (!match?.[1] || !match[2]) return undefined;
    const step = context.steps[match[1]];
    const { head, pointer } = splitPointer(match[2]);
    return withPointer(readNamed(step?.outputs, head), pointer);
  }

  if (kind === 'workflows') {
    const match = /^([A-Za-z0-9_-]+)\.(inputs|outputs)\.(.+)$/.exec(rest);
    if (!match?.[1] || !match[2] || !match[3]) return undefined;
    const workflow = context.workflows[match[1]];
    const map = match[2] === 'inputs' ? workflow?.inputs : workflow?.outputs;
    const { head, pointer } = splitPointer(match[3]);
    return withPointer(readNamed(map, head), pointer);
  }

  if (kind === 'sourceDescriptions') {
    const match = /^([A-Za-z0-9_-]+)\.(.+)$/.exec(rest);
    if (!match?.[1] || !match[2]) return undefined;
    const description = context.sourceDescriptions[match[1]];
    if (!description) return undefined;
    return Object.hasOwn(description, match[2]) ? readKey(description, match[2]) : undefined;
  }

  // components
  const match = /^(parameters|successActions|failureActions|inputs)\.(.+)$/.exec(rest);
  if (!match?.[1] || !match[2]) return undefined;
  const group = context.components?.[match[1]];
  return isRecord(group) ? readNamed(group, match[2]) : undefined;
}

/** Converts a resolved value for embedding in a string (spec: JSON for structures). */
export function stringifyEmbedded(value: unknown): string {
  if (value === undefined) return '';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

const EMBEDDED_PATTERN = /\{(\$[^{}]+)\}/g;

/** Replaces each `{$expr}` in a string with its string form. */
export function interpolateExpressions(template: string, context: ArazzoRuntimeContext): string {
  return template.replace(EMBEDDED_PATTERN, (whole, expression: string) =>
    isRuntimeExpression(expression)
      ? stringifyEmbedded(evaluateRuntimeExpression(expression, context))
      : whole
  );
}

export function expressionTypeName(type: unknown): string | undefined {
  if (typeof type === 'string') return type;
  if (isRecord(type) && typeof type.type === 'string') return type.type;
  return undefined;
}

export function isSelectorObject(value: unknown): value is {
  context: string;
  selector: string;
  type: unknown;
} {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return (
    typeof value.context === 'string' &&
    typeof value.selector === 'string' &&
    value.type !== undefined &&
    keys.every((key) => key === 'context' || key === 'selector' || key === 'type')
  );
}

/**
 * Applies a JSONPath query. A path that jsonpath-plus reads goes there, in its
 * safe mode, as in every earlier version: it takes `@.price == 5` and `.length`
 * otherwise than RFC 9535, and saved workflows rely on that. The RFC evaluator
 * reads the forms jsonpath-plus never matched, such as `[?@.id == 2]`, and steps
 * in where it gives up, as on a member that only some items have.
 */
export function queryJsonPath(value: unknown, path: string): unknown[] {
  const json = maybeParseJson(value);
  if (json === null || typeof json !== 'object') return [];
  const { find, rfcOnly, readsLength } = readJsonPath(path);
  if (find && rfcOnly) return find(json);
  try {
    const result = JSONPath({ path, json, eval: 'safe', wrap: true }) as unknown;
    return Array.isArray(result) ? result : [];
  } catch (error) {
    if (!find || readsLength) throw error;
    return find(json);
  }
}

/** Evaluates a Selector Object (jsonpointer, jsonpath). XPath is unsupported. */
export function evaluateSelector(
  selector: { context: string; selector: string; type: unknown },
  context: ArazzoRuntimeContext
): unknown {
  const base = evaluateRuntimeExpression(selector.context, context);
  const type = expressionTypeName(selector.type);
  if (type === 'jsonpointer') return resolveJsonPointer(base, selector.selector);
  if (type === 'jsonpath') {
    const result = queryJsonPath(base, interpolateExpressions(selector.selector, context));
    return result.length === 1 ? result[0] : result.length === 0 ? undefined : result;
  }
  throw new Error(`Selector type '${type ?? 'unknown'}' is not supported.`);
}

/**
 * Resolves a value position (parameter value, payload, output): a whole
 * runtime expression keeps its type, `{$expr}` is embedded into strings,
 * Selector Objects are evaluated, and containers are resolved recursively.
 */
export function resolveArazzoValue(value: unknown, context: ArazzoRuntimeContext): unknown {
  if (typeof value === 'string') {
    if (isRuntimeExpression(value) && !/\s/.test(value.trim())) {
      return evaluateRuntimeExpression(value, context);
    }
    return value.includes('{$') ? interpolateExpressions(value, context) : value;
  }
  if (Array.isArray(value)) return value.map((item) => resolveArazzoValue(item, context));
  if (isSelectorObject(value)) return evaluateSelector(value, context);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = resolveArazzoValue(item, context);
    return out;
  }
  return value;
}

/** Step ids referenced through `$steps.<id>.` anywhere in a value tree. */
export function referencedStepIds(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    for (const [, id] of value.matchAll(/\$steps\.([A-Za-z0-9_-]+)\./g)) into.add(id as string);
  } else if (Array.isArray(value)) {
    for (const item of value) referencedStepIds(item, into);
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) referencedStepIds(item, into);
  }
  return into;
}
