import { JSON_SCHEMA, load } from 'js-yaml';

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => x !== null && typeof x === 'object' && !Array.isArray(x);
const own = (o: object, k: string) => Object.hasOwn(o, k);
const listOfObjects = (x: unknown): x is Obj[] => Array.isArray(x) && x.every(isObj);
const methods = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'];
const ignored = new Set([
  'description',
  'summary',
  'example',
  'examples',
  'externalDocs',
  'tags',
  'deprecated',
]);
/** Annotation members: compared only to report a docs-only change. */
const docs = new Set(['description', 'summary', 'example', 'examples', 'externalDocs']);
/** Members whose contents are data, never schema structure or references. */
const literals = new Set(['const', 'enum', 'default']);
/** Members whose keys are names (properties, media types, statuses...), not keywords. */
const names = new Set([
  'properties',
  'patternProperties',
  'headers',
  'content',
  'responses',
  '$defs',
  'mapping',
  'dependentSchemas',
  'dependentRequired',
  'encoding',
  'links',
  'variables',
  'scopes',
]);
const idPattern = /^[A-Za-z0-9_.:-]{1,100}$/;
const MAX_CHANGES = 20;
export const IMPACT_MAX_BYTES = 512 * 1024;
/** Bump the version when the compared subset, classification or report shape changes. */
export const IMPACT_ANALYZER = { name: 'restura-openapi-impact', version: 2 } as const;
export type ImpactReason =
  | 'invalid-input'
  | 'unreadable-input'
  | 'unsupported-version'
  | 'unsupported-reference'
  | 'recursive-reference'
  | 'input-limit'
  | 'unsupported-structure'
  | 'duplicate-mapping-key'
  | 'ambiguous-operation-identity';
class Unverified extends Error {
  readonly reason: ImpactReason;
  constructor(reason: ImpactReason) {
    super(reason);
    this.reason = reason;
  }
}
/** A value compared as a whole: literal data, or an annotation when `docs` is set. */
class Leaf {
  readonly json: string;
  readonly docs: boolean;
  constructor(json: string, annotation: boolean) {
    this.json = json;
    this.docs = annotation;
  }
}
interface Operation {
  method: string;
  path: string;
  id?: string | undefined;
  tree?: Obj | undefined;
  reason?: ImpactReason | undefined;
}
interface ParsedSpec {
  operations: Map<string, Operation>;
  webhooks?: string | undefined;
}
export type ImpactClass = 'potentially-breaking' | 'non-breaking' | 'docs-only';
export type ImpactCoverage = 'mapped-not-run' | 'unmapped' | 'ambiguous' | 'unknown';
export interface ImpactChange {
  /** JSON pointer into the operation as compared (local refs inlined, parameters keyed in:name). */
  pointer: string;
  impact: ImpactClass;
}
export interface ImpactFinding {
  operation: string;
  operationId?: string | undefined;
  /** Where the operation is declared: head, or base for a removed operation. */
  pointer: string;
  change: 'added' | 'removed' | 'changed' | 'unknown';
  impact?: ImpactClass | undefined;
  changes?: ImpactChange[] | undefined;
  changesOmitted?: number | undefined;
  coverage: ImpactCoverage;
  mappingSource?: 'operationId' | 'method-path' | undefined;
  caseIds: string[];
  reason?: string | undefined;
}
export interface ImpactSummary {
  /** Added, removed or changed operations, docs-only edits excluded. */
  impacting: number;
  docsOnly: number;
  unknown: number;
  /** Coverage of the impacting operations. */
  mapped: number;
  unmapped: number;
  ambiguous: number;
  staleMappings: number;
}
export interface ImpactReport {
  schemaVersion: 2;
  analyzer: typeof IMPACT_ANALYZER;
  base: string;
  head: string;
  status: 'evaluated' | 'not-verified';
  reason?: ImpactReason | undefined;
  summary: ImpactSummary;
  findings: ImpactFinding[];
  /** Coverage map keys that match no operation in the head document. */
  staleMappings: string[];
}

function emptyReport(base: string, head: string, reason?: ImpactReason): ImpactReport {
  return {
    schemaVersion: 2,
    analyzer: IMPACT_ANALYZER,
    base,
    head,
    status: reason ? 'not-verified' : 'evaluated',
    ...(reason ? { reason } : {}),
    summary: {
      impacting: 0,
      docsOnly: 0,
      unknown: 0,
      mapped: 0,
      unmapped: 0,
      ambiguous: 0,
      staleMappings: 0,
    },
    findings: [],
    staleMappings: [],
  };
}

/** A report for input that could not be analysed at all. */
export function notVerifiedImpactReport(
  base: string,
  head: string,
  reason: ImpactReason
): ImpactReport {
  return emptyReport(base, head, reason);
}

/** 0: evaluated and every impacting change mapped; 1: coverage gaps; 2: not verified. */
export function impactExitCode(report: ImpactReport): 0 | 1 | 2 {
  if (report.status === 'not-verified') return 2;
  const { unmapped, ambiguous, staleMappings } = report.summary;
  return unmapped + ambiguous + staleMappings > 0 ? 1 : 0;
}

const normalisePath = (path: string) => path.replace(/\{[^}/]*\}/g, '{}');
const escapePointer = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

function document(text: string): Obj {
  if (text.length > IMPACT_MAX_BYTES) throw new Unverified('input-limit');
  const value: unknown = load(text, { schema: JSON_SCHEMA });
  if (!isObj(value)) throw new Unverified('invalid-input');
  return value;
}

function pointer(root: Obj, ref: unknown): unknown {
  if (typeof ref !== 'string' || !ref.startsWith('#/') || /%(?![0-9a-f]{2})/i.test(ref)) {
    throw new Unverified('unsupported-reference');
  }
  let out: unknown = root;
  for (const segment of decodeURIComponent(ref.slice(2)).split('/')) {
    if (/~(?![01])/.test(segment)) throw new Unverified('unsupported-reference');
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    if ((!isObj(out) && !Array.isArray(out)) || !own(out, key)) {
      throw new Unverified('unsupported-reference');
    }
    out = (out as Obj)[key];
  }
  return out;
}

/** Key parameters by location and name; path template names become their positions. */
function parameterMap(path: string, levels: unknown[]): Obj {
  const template = [...path.matchAll(/\{([^}/]*)\}/g)].map((match) => match[1]);
  const entries = new Map<string, unknown>();
  for (const level of levels) {
    const seen = new Set<string>();
    for (const param of Array.isArray(level) ? level : []) {
      if (!isObj(param) || typeof param.name !== 'string' || typeof param.in !== 'string') {
        throw new Unverified('invalid-input');
      }
      const position = param.in === 'path' ? template.indexOf(param.name) : -1;
      const name = position >= 0 ? `{${position}}` : param.name;
      const key = `${param.in}:${name}`;
      if (seen.has(key)) throw new Unverified('invalid-input');
      seen.add(key);
      // An operation parameter overrides the Path Item's with the same location and name.
      entries.set(key, position >= 0 ? { ...param, name } : param);
    }
  }
  return Object.fromEntries([...entries.keys()].sort().map((key) => [key, entries.get(key)]));
}

function parse(root: Obj): ParsedSpec {
  if (typeof root.openapi !== 'string' || !/^3\.[01]\.\d+$/.test(root.openapi)) {
    throw new Unverified('unsupported-version');
  }
  if (!isObj(root.paths)) throw new Unverified('invalid-input');
  if (['servers', 'security'].some((k) => own(root, k) && !listOfObjects(root[k]))) {
    throw new Unverified('invalid-input');
  }
  const paths = root.paths;
  const out = new Map<string, Operation>();
  let remaining = 20_000;
  let remainingText = 2 * 1024 * 1024;
  const active = new WeakSet<object>();
  function canonical(
    node: unknown,
    depth: number,
    context: 'structure' | 'names' | 'literal' = 'structure'
  ): unknown {
    if (depth > 48 || --remaining < 0) throw new Unverified('input-limit');
    if (typeof node === 'string') remainingText -= node.length;
    if (remainingText < 0) throw new Unverified('input-limit');
    if (!isObj(node) && !Array.isArray(node)) return node;
    if (active.has(node)) throw new Unverified('recursive-reference');
    active.add(node);
    try {
      if (Array.isArray(node)) {
        return node.map((x) =>
          canonical(x, depth + 1, context === 'literal' ? 'literal' : 'structure')
        );
      }
      if (context === 'structure' && own(node, '$ref')) {
        if (Object.keys(node).some((k) => k !== '$ref' && !ignored.has(k))) {
          throw new Unverified('unsupported-reference');
        }
        return canonical(pointer(root, node.$ref), depth + 1);
      }
      return Object.fromEntries(
        Object.keys(node)
          .sort()
          .map((k) => {
            if (context === 'literal') return [k, canonical(node[k], depth + 1, 'literal')];
            if (context === 'names') return [k, canonical(node[k], depth + 1)];
            if (docs.has(k) || literals.has(k)) {
              const value = JSON.stringify(canonical(node[k], depth + 1, 'literal'));
              return [k, new Leaf(value, docs.has(k))];
            }
            return [k, canonical(node[k], depth + 1, names.has(k) ? 'names' : 'structure')];
          })
      );
    } finally {
      active.delete(node);
    }
  }
  const components = isObj(root.components) ? root.components : {};
  const schemes = isObj(components.securitySchemes) ? components.securitySchemes : {};
  /** Requirements with the schemes they name, so a scheme edit reaches the operations using it. */
  function security(requirements: unknown): unknown {
    if (requirements === undefined) return null;
    if (!listOfObjects(requirements)) throw new Unverified('invalid-input');
    return requirements.map((requirement) =>
      Object.fromEntries(
        Object.keys(requirement)
          .sort()
          .map((name) => {
            if (!own(schemes, name)) throw new Unverified('invalid-input');
            const scopes = JSON.stringify(canonical(requirement[name], 2, 'literal'));
            return [name, { scheme: canonical(schemes[name], 2), scopes: new Leaf(scopes, false) }];
          })
      )
    );
  }
  for (const path of Object.keys(paths).sort()) {
    if (path.startsWith('x-')) continue;
    if (!/^\/[A-Za-z0-9_./{}:~%-]{0,254}$/.test(path))
      throw new Unverified('unsupported-structure');
    const item = paths[path];
    if (!isObj(item) || own(item, '$ref')) throw new Unverified('unsupported-structure');
    const validPathItemKey = (key: string): boolean => {
      if (methods.includes(key) || key.startsWith('x-')) return true;
      if (key === 'summary' || key === 'description') return typeof item[key] === 'string';
      if (key === 'parameters' || key === 'servers') return listOfObjects(item[key]);
      // Unknown Path Item members are outside the first profile.
      return false;
    };
    if (!Object.keys(item).every(validPathItemKey)) throw new Unverified('unsupported-structure');
    for (const method of methods) {
      if (!own(item, method)) continue;
      const op = item[method];
      if (!isObj(op)) throw new Unverified('invalid-input');
      const id =
        typeof op.operationId === 'string' && idPattern.test(op.operationId)
          ? op.operationId
          : undefined;
      const key = `${method.toUpperCase()} ${normalisePath(path)}`;
      const entry: Operation = { method: method.toUpperCase(), path, id };
      try {
        const allowed = new Set([
          'operationId',
          'parameters',
          'requestBody',
          'responses',
          'security',
          'servers',
        ]);
        if (
          Object.keys(op).some((k) => !allowed.has(k) && !ignored.has(k) && !k.startsWith('x-'))
        ) {
          throw new Unverified('unsupported-structure');
        }
        if (
          !isObj(op.responses) ||
          (own(op, 'parameters') && !listOfObjects(op.parameters)) ||
          (own(op, 'servers') && !listOfObjects(op.servers)) ||
          (own(op, 'requestBody') && !isObj(op.requestBody)) ||
          (own(op, 'operationId') && !id)
        ) {
          throw new Unverified('invalid-input');
        }
        const annotations = Object.fromEntries(
          [...docs].filter((k) => own(op, k)).map((k) => [k, op[k]])
        );
        // The operation's own security and servers override the Path Item's and the root's.
        const servers = own(op, 'servers') ? op.servers : (item.servers ?? root.servers);
        entry.tree = {
          ...(canonical(annotations, 0) as Obj),
          operationId: id ?? null,
          parameters: parameterMap(path, [
            canonical(item.parameters ?? [], 1),
            canonical(op.parameters ?? [], 1),
          ]),
          requestBody: canonical(op.requestBody ?? null, 1),
          responses: canonical(op.responses, 1, 'names'),
          security: security(own(op, 'security') ? op.security : root.security),
          servers: canonical(servers ?? null, 1),
        };
      } catch (error) {
        entry.reason = error instanceof Unverified ? error.reason : 'invalid-input';
      }
      if (out.has(key)) {
        // Templated paths that differ only in parameter names are one operation.
        entry.reason = 'ambiguous-operation-identity';
        entry.tree = undefined;
      }
      out.set(key, entry);
    }
  }
  let webhooks: string | undefined;
  if (own(root, 'webhooks')) {
    try {
      webhooks = JSON.stringify(canonical(root.webhooks, 0));
    } catch (error) {
      webhooks = `!${error instanceof Unverified ? error.reason : 'invalid-input'}`;
    }
  }
  return { operations: out, webhooks };
}

interface Difference {
  segments: string[];
  docs: boolean;
  added: boolean;
}

function differences(a: unknown, b: unknown, segments: string[], out: Difference[]): void {
  if (a instanceof Leaf || b instanceof Leaf) {
    if (a instanceof Leaf && b instanceof Leaf && a.json === b.json) return;
    const annotation = [a, b].every((v) => v === undefined || (v instanceof Leaf && v.docs));
    out.push({ segments, docs: annotation, added: a === undefined });
    return;
  }
  const arrays = Array.isArray(a) && Array.isArray(b);
  if (arrays || (isObj(a) && isObj(b))) {
    const left = a as Obj;
    const right = b as Obj;
    const length = arrays ? Math.max((a as unknown[]).length, (b as unknown[]).length) : 0;
    const keys = arrays
      ? Array.from({ length }, (_, i) => `${i}`)
      : [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    for (const key of keys) {
      differences(
        own(left, key) ? left[key] : undefined,
        own(right, key) ? right[key] : undefined,
        [...segments, key],
        out
      );
    }
    return;
  }
  if (a !== b) out.push({ segments, docs: false, added: a === undefined });
}

/** Deliberately narrow: anything not known to be safe is potentially breaking. */
function classify(difference: Difference, head: Obj | undefined): ImpactClass {
  if (difference.docs) return 'docs-only';
  const [first, second, ...rest] = difference.segments;
  // operationId is not sent on the wire; a rename is not inferred to break a client.
  if (first === 'operationId' && second === undefined) return 'non-breaking';
  if (first === 'parameters' && second !== undefined && !rest.length && difference.added) {
    const params = head?.parameters;
    const param = isObj(params) ? params[second] : undefined;
    if (isObj(param) && param.in !== 'path' && param.required !== true) return 'non-breaking';
  }
  return 'potentially-breaking';
}

const severity: ImpactClass[] = ['docs-only', 'non-breaking', 'potentially-breaking'];

interface Links {
  byId: Map<string, string[]>;
  byRoute: Map<string, string[]>;
  /** The key as written, by `id:` or `route:` plus its normalised form. */
  written: Map<string, string>;
}

/** JSON.parse keeps the last of two equal keys, so look for repeats in the (valid) source. */
function hasDuplicateKey(text: string): boolean {
  const frames: (Set<string> | null)[] = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      const frame = frames.at(-1);
      if (frame && expectKey) {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (frame.has(key)) return true;
        frame.add(key);
        expectKey = false;
      }
      i = end;
    } else if (c === '{' || c === '[') {
      frames.push(c === '{' ? new Set() : null);
      expectKey = c === '{';
    } else if (c === '}' || c === ']') {
      frames.pop();
      expectKey = false;
    } else if (c === ',') {
      expectKey = Boolean(frames.at(-1));
    }
  }
  return false;
}

function links(mapping: string): Links {
  if (mapping.length > IMPACT_MAX_BYTES) throw new Unverified('input-limit');
  let value: unknown;
  try {
    value = JSON.parse(mapping);
  } catch {
    throw new Unverified('invalid-input');
  }
  if (!isObj(value)) throw new Unverified('invalid-input');
  if (hasDuplicateKey(mapping)) throw new Unverified('duplicate-mapping-key');
  const out: Links = { byId: new Map(), byRoute: new Map(), written: new Map() };
  for (const [key, cases] of Object.entries(value)) {
    if (
      !Array.isArray(cases) ||
      cases.length === 0 ||
      cases.some((x) => typeof x !== 'string' || !idPattern.test(x))
    ) {
      throw new Unverified('invalid-input');
    }
    const sorted = [...new Set<string>(cases)].sort();
    const route = /^([A-Za-z]+) (\/[A-Za-z0-9_./{}:~%-]{0,254})$/.exec(key);
    const method = route?.[1]?.toLowerCase();
    if (route?.[2] && method && methods.includes(method)) {
      const normalised = `${method.toUpperCase()} ${normalisePath(route[2])}`;
      // `GET /users/{id}` and `GET /users/{userId}` name the same operation.
      if (out.byRoute.has(normalised)) throw new Unverified('duplicate-mapping-key');
      out.byRoute.set(normalised, sorted);
      out.written.set(`route:${normalised}`, key);
    } else if (idPattern.test(key)) {
      out.byId.set(key, sorted);
      out.written.set(`id:${key}`, key);
    } else {
      throw new Unverified('invalid-input');
    }
  }
  return out;
}

const declaredAt = (op: Operation) =>
  `#/paths/${escapePointer(op.path)}/${op.method.toLowerCase()}`;

/** Structural and advisory only. No verdict about backward compatibility or executed tests. */
export function compareOpenApiImpact(
  before: string,
  after: string,
  mapping: string,
  base: string,
  head: string
): ImpactReport {
  const report = emptyReport(base, head);
  const { summary } = report;
  try {
    const map = links(mapping);
    const previous = parse(document(before));
    const next = parse(document(after));
    const idKeys = (entries: Map<string, Operation>) => {
      const result = new Map<string, string[]>();
      for (const [key, { id }] of entries) if (id) result.set(id, [...(result.get(id) ?? []), key]);
      return result;
    };
    const oldIds = idKeys(previous.operations);
    const newIds = idKeys(next.operations);
    const elsewhere = (ids: Map<string, string[]>, id: string | undefined, key: string) =>
      Boolean(id && (ids.get(id) ?? []).some((other) => other !== key));
    const keys = [...new Set([...previous.operations.keys(), ...next.operations.keys()])].sort();
    for (const key of keys) {
      const a = previous.operations.get(key);
      const b = next.operations.get(key);
      const found: Difference[] = [];
      if (a?.tree && b?.tree) differences(a.tree, b.tree, [], found);
      const reason = a?.reason ?? b?.reason;
      if (!reason && a && b && !found.length) continue;
      const op = (b ?? a) as Operation;
      // A moved or duplicated operationId is not inferred to be the same operation.
      const ambiguous =
        elsewhere(oldIds, a?.id, key) ||
        elsewhere(newIds, b?.id, key) ||
        elsewhere(oldIds, b?.id, key) ||
        elsewhere(newIds, a?.id, key);
      const finding: ImpactFinding = {
        operation: `${op.method} ${op.path}`,
        ...(op.id ? { operationId: op.id } : {}),
        pointer: declaredAt(op),
        change: 'unknown',
        coverage: 'unknown',
        caseIds: [],
      };
      report.findings.push(finding);
      if (reason || ambiguous) {
        finding.reason = reason ?? 'ambiguous-operation-identity';
        report.status = 'not-verified';
        summary.unknown++;
        continue;
      }
      const changes = found.map((difference) => ({
        pointer: `/${difference.segments.map(escapePointer).join('/')}`,
        impact: classify(difference, b?.tree),
      }));
      finding.change = !a ? 'added' : !b ? 'removed' : 'changed';
      finding.impact = !a
        ? 'non-breaking'
        : !b
          ? 'potentially-breaking'
          : severity[Math.max(0, ...changes.map((c) => severity.indexOf(c.impact)))];
      if (changes.length) finding.changes = changes.slice(0, MAX_CHANGES);
      if (changes.length > MAX_CHANGES) finding.changesOmitted = changes.length - MAX_CHANGES;
      const byId = op.id ? map.byId.get(op.id) : undefined;
      const byRoute = map.byRoute.get(key);
      if (byId && byRoute) {
        finding.coverage = 'ambiguous';
        finding.reason = 'ambiguous-mapping';
      } else if (byId || byRoute) {
        finding.coverage = 'mapped-not-run';
        finding.mappingSource = byId ? 'operationId' : 'method-path';
        finding.caseIds = [...(byId ?? byRoute ?? [])];
      } else {
        finding.coverage = 'unmapped';
      }
      if (finding.impact === 'docs-only') {
        summary.docsOnly++;
      } else {
        summary.impacting++;
        if (finding.coverage === 'mapped-not-run') summary.mapped++;
        else if (finding.coverage === 'ambiguous') summary.ambiguous++;
        else summary.unmapped++;
      }
    }
    if (previous.webhooks !== next.webhooks) {
      // Webhooks are not compared operation by operation in this profile.
      report.status = 'not-verified';
      summary.unknown++;
      report.findings.push({
        operation: 'webhooks',
        pointer: '#/webhooks',
        change: 'unknown',
        coverage: 'unknown',
        caseIds: [],
        reason: 'unsupported-structure',
      });
    }
    const stale = [
      ...[...map.byId.keys()].filter((id) => !newIds.has(id)).map((id) => `id:${id}`),
      ...[...map.byRoute.keys()]
        .filter((route) => !next.operations.has(route))
        .map((route) => `route:${route}`),
    ];
    report.staleMappings = stale.map((key) => map.written.get(key) ?? key).sort();
    summary.staleMappings = report.staleMappings.length;
    return report;
  } catch (error) {
    return emptyReport(base, head, error instanceof Unverified ? error.reason : 'invalid-input');
  }
}
