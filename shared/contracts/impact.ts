import { JSON_SCHEMA, load } from 'js-yaml';

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => x !== null && typeof x === 'object' && !Array.isArray(x);
const own = (o: object, k: string) => Object.hasOwn(o, k);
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
const security = ['security', 'servers', 'webhooks', 'callbacks', 'links'];
export const IMPACT_MAX_BYTES = 512 * 1024;
type Reason =
  | 'invalid-input'
  | 'unsupported-version'
  | 'unsupported-reference'
  | 'recursive-reference'
  | 'input-limit'
  | 'unsupported-structure';
class Unverified extends Error {
  readonly reason: Reason;
  constructor(reason: Reason) {
    super(reason);
    this.reason = reason;
  }
}
interface Operation {
  id?: string | undefined;
  shape?: string | undefined;
  reason?: Reason | undefined;
}
interface Finding {
  operation: string;
  change: 'added' | 'removed' | 'changed' | 'unknown';
  coverage: 'mapped-not-run' | 'unknown';
  caseIds: string[];
  reason?: string | undefined;
}
export interface ImpactReport {
  schemaVersion: 1;
  base: string;
  head: string;
  status: 'evaluated' | 'not-verified';
  findings: Finding[];
  reason?: Reason | undefined;
}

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

function operations(root: Obj): Map<string, Operation> {
  if (typeof root.openapi !== 'string' || !/^3\.[01]\.\d+$/.test(root.openapi)) {
    throw new Unverified('unsupported-version');
  }
  if (!isObj(root.paths)) throw new Unverified('invalid-input');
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
          .map((k) => [
            k,
            canonical(
              node[k],
              depth + 1,
              context === 'literal' ||
                (context === 'structure' &&
                  ['const', 'enum', 'default', 'example', 'examples'].includes(k))
                ? 'literal'
                : context === 'structure' &&
                    [
                      'properties',
                      'patternProperties',
                      'headers',
                      'content',
                      'responses',
                      '$defs',
                      'mapping',
                      'dependentSchemas',
                      'dependentRequired',
                    ].includes(k)
                  ? 'names'
                  : 'structure'
            ),
          ])
      );
    } finally {
      active.delete(node);
    }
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
      if (key === 'parameters')
        return Array.isArray(item.parameters) && item.parameters.every(isObj);
      // Server/security overrides and unknown Path Item members are outside the first profile.
      return false;
    };
    if (!Object.keys(item).every(validPathItemKey)) throw new Unverified('unsupported-structure');
    for (const method of methods) {
      if (!own(item, method)) continue;
      const op = item[method];
      if (!isObj(op)) throw new Unverified('invalid-input');
      const id =
        typeof op.operationId === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(op.operationId)
          ? op.operationId
          : undefined;
      try {
        if (security.some((k) => own(op, k) || own(item, k) || own(root, k))) {
          throw new Unverified('unsupported-structure');
        }
        const allowed = new Set(['operationId', 'parameters', 'requestBody', 'responses']);
        if (
          Object.keys(op).some((k) => !allowed.has(k) && !ignored.has(k) && !k.startsWith('x-'))
        ) {
          throw new Unverified('unsupported-structure');
        }
        if (
          !isObj(op.responses) ||
          (own(op, 'parameters') &&
            (!Array.isArray(op.parameters) || !op.parameters.every(isObj))) ||
          (own(op, 'requestBody') && !isObj(op.requestBody)) ||
          (own(op, 'operationId') && !id)
        ) {
          throw new Unverified('invalid-input');
        }
        out.set(`${method.toUpperCase()} ${path}`, {
          id,
          shape: JSON.stringify(
            canonical(
              {
                pathParameters: item.parameters ?? [],
                parameters: op.parameters ?? [],
                requestBody: op.requestBody ?? null,
                responses: op.responses,
              },
              0
            )
          ),
        });
      } catch (error) {
        out.set(`${method.toUpperCase()} ${path}`, {
          id,
          reason: error instanceof Unverified ? error.reason : 'invalid-input',
        });
      }
    }
  }
  return out;
}

/** Structural and advisory only. No verdict about backward compatibility or executed tests. */
export function compareOpenApiImpact(
  before: string,
  after: string,
  mapping: string,
  base: string,
  head: string
): ImpactReport {
  const report: ImpactReport = { schemaVersion: 1, base, head, status: 'evaluated', findings: [] };
  try {
    if (mapping.length > IMPACT_MAX_BYTES) throw new Unverified('input-limit');
    const links: unknown = JSON.parse(mapping);
    if (
      !isObj(links) ||
      Object.values(links).some(
        (v) =>
          !Array.isArray(v) ||
          v.length === 0 ||
          v.some((x) => typeof x !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(x))
      )
    ) {
      throw new Unverified('invalid-input');
    }
    const previous = operations(document(before));
    const next = operations(document(after));
    const counts = (entries: Map<string, Operation>) => {
      const result = new Map<string, number>();
      for (const { id } of entries.values()) if (id) result.set(id, (result.get(id) ?? 0) + 1);
      return result;
    };
    const oldIds = counts(previous);
    const newIds = counts(next);
    for (const key of [...new Set([...previous.keys(), ...next.keys()])].sort()) {
      const a = previous.get(key);
      const b = next.get(key);
      const reason = a?.reason ?? b?.reason;
      if (!reason && a && b && a.shape === b.shape && a.id === b.id) continue;
      const id = b?.id ?? a?.id;
      // A moved or renamed operation is not inferred to be the same operation.
      const ambiguous =
        (a && b && a.id !== b.id) ||
        (id && ((oldIds.get(id) ?? 0) > (a ? 1 : 0) || (newIds.get(id) ?? 0) > (b ? 1 : 0)));
      const candidates = !reason && !ambiguous && id && own(links, id) ? links[id] : undefined;
      const caseIds = Array.isArray(candidates) ? [...new Set<string>(candidates)].sort() : [];
      report.findings.push({
        operation: key,
        change: reason || ambiguous ? 'unknown' : !a ? 'added' : !b ? 'removed' : 'changed',
        coverage: caseIds.length ? 'mapped-not-run' : 'unknown',
        caseIds,
        ...(reason
          ? { reason }
          : ambiguous
            ? { reason: 'ambiguous-operation-identity' }
            : !caseIds.length
              ? { reason: 'unmapped' }
              : {}),
      });
      if (reason || ambiguous) report.status = 'not-verified';
    }
    return report;
  } catch (error) {
    return {
      ...report,
      findings: [],
      status: 'not-verified',
      reason: error instanceof Unverified ? error.reason : 'invalid-input',
    };
  }
}
