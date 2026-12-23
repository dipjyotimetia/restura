/**
 * Contract spec parsing for hosts that have no `swagger-parser` (the CLI).
 *
 * Pure: JSON/YAML text in, a self-contained OpenAPI document out. Only internal
 * `#/...` references are resolved (the same `external: false` policy the
 * renderer's `specLoader` applies), so loading a spec never reads another file
 * or URL. Cyclic references become cyclic object graphs, which the validator's
 * normaliser and the eval-free schema checker both tolerate.
 */
import { load as loadYaml } from 'js-yaml';
import { YAML_IMPORT_SCHEMA } from '../yaml/import-schema';
import type { AnyOpenAPISpec } from './operationMatcher';

export type ContractDialect = 'draft-07' | '2020-12';

export interface LoadedContract {
  spec: AnyOpenAPISpec;
  /** OpenAPI 3.0 maps to 'draft-07'; 3.1 maps to '2020-12'. */
  schemaDialect: ContractDialect;
}

function lookupPointer(root: unknown, ref: string): unknown {
  const pointer = ref.slice(1); // drop '#'
  if (pointer === '') return root;
  let node: unknown = root;
  for (const raw of pointer.slice(1).split('/')) {
    let seg = raw;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      // keep the raw segment
    }
    seg = seg.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[seg];
  }
  return node;
}

/** Resolve every internal `$ref` in place of the `$ref` node; returns a copy. */
export function dereferenceLocalRefs<T>(root: T): T {
  const copies = new WeakMap<object, unknown>();
  const resolved = new Map<string, unknown>();
  const walk = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node;
    const cached = copies.get(node);
    if (cached !== undefined) return cached;
    if (Array.isArray(node)) {
      const out: unknown[] = [];
      copies.set(node, out);
      for (const item of node) out.push(walk(item));
      return out;
    }
    const src = node as Record<string, unknown>;
    const ref = src.$ref;
    if (typeof ref === 'string' && ref.startsWith('#')) {
      if (resolved.has(ref)) return resolved.get(ref);
      const target = lookupPointer(root, ref);
      if (target === undefined) throw new Error(`Unresolvable $ref "${ref}"`);
      const out = walk(target);
      resolved.set(ref, out);
      return out;
    }
    const out: Record<string, unknown> = {};
    copies.set(node, out);
    for (const [key, value] of Object.entries(src)) out[key] = walk(value);
    return out;
  };
  return walk(root) as T;
}

/**
 * A parse failure without the parser's message: js-yaml and V8's JSON errors
 * quote the surrounding source, and a spec path can point at a file that is
 * not a spec at all (a credentials file), so only the reason and position
 * are reported.
 */
function describeParseError(err: unknown): string {
  const yaml = err as {
    name?: unknown;
    reason?: unknown;
    mark?: { line?: unknown; column?: unknown };
  };
  if (yaml?.name === 'YAMLException') {
    const reason = typeof yaml.reason === 'string' ? yaml.reason : 'invalid YAML';
    const line = typeof yaml.mark?.line === 'number' ? yaml.mark.line + 1 : undefined;
    const column = typeof yaml.mark?.column === 'number' ? yaml.mark.column + 1 : undefined;
    return line === undefined ? reason : `${reason} (line ${line}, column ${column ?? 1})`;
  }
  return err instanceof SyntaxError ? 'invalid JSON' : 'unreadable document';
}

/** Parse JSON or YAML OpenAPI text into a dereferenced document. Throws a readable error. */
export function loadContractFromText(raw: string): LoadedContract {
  let parsed: unknown;
  try {
    parsed = raw.trimStart().startsWith('{')
      ? JSON.parse(raw)
      : loadYaml(raw, { schema: YAML_IMPORT_SCHEMA });
  } catch (err) {
    throw new Error(`Failed to parse spec: ${describeParseError(err)}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Failed to parse spec: not an OpenAPI document');
  }
  const doc = dereferenceLocalRefs(parsed as AnyOpenAPISpec);
  const version = (doc as { openapi?: unknown }).openapi;
  if (typeof version !== 'string') {
    throw new Error('Spec has no "openapi" version field (OpenAPI 3.x is supported)');
  }
  return { spec: doc, schemaDialect: version.startsWith('3.1') ? '2020-12' : 'draft-07' };
}
