import type { McpJsonSchema } from '@/types';

/** Bound on the steps one property may take (a `$ref` chain, nested wrappers). */
const MAX_STEPS = 32;

/** The schema a local `#/…` pointer names, or undefined. Remote refs are never fetched. */
function lookUpLocalRef(root: McpJsonSchema, ref: string): McpJsonSchema | undefined {
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) return undefined;
  let node: unknown = root;
  for (const part of ref.slice(2).split('/')) {
    let key = part;
    try {
      key = decodeURIComponent(part);
    } catch {
      // Not percent-encoded: use it as written.
    }
    key = key.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, key)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node && typeof node === 'object' && !Array.isArray(node)
    ? (node as McpJsonSchema)
    : undefined;
}

function isNullSchema(schema: McpJsonSchema): boolean {
  if (Array.isArray(schema.type)) return schema.type.every((type) => type === 'null');
  return schema.type === 'null' || (schema.enum?.length === 1 && schema.enum[0] === null);
}

/** The single schema a wrapper stands for: `Optional[X]` is `anyOf: [X, null]`. */
function onlyBranch(branches: McpJsonSchema[] | undefined): McpJsonSchema | undefined {
  const branch = branches?.filter((candidate) => !isNullSchema(candidate));
  return branch?.length === 1 ? branch[0] : undefined;
}

/**
 * The schema a tool argument really has: follows local `$ref`s into
 * `$defs` / `definitions` and unwraps `anyOf` / `oneOf` / `allOf` that hold one
 * schema once `null` is left out. That is how Pydantic (FastMCP) writes nested
 * models, enums and optional arguments. Keywords beside the wrapper win, as its
 * `description` and `default` do in Pydantic. What cannot be resolved (a cycle
 * of refs, a remote ref) is returned as it stands.
 */
export function resolveMcpSchema(schema: McpJsonSchema, root: McpJsonSchema): McpJsonSchema {
  let current = schema;
  const followed = new Set<string>();
  for (let step = 0; step < MAX_STEPS; step++) {
    const { $ref, ...rest } = current;
    if ($ref !== undefined) {
      const target = followed.has($ref) ? undefined : lookUpLocalRef(root, $ref);
      if (!target) return current;
      followed.add($ref);
      current = { ...target, ...rest };
      continue;
    }
    const wrapper = (['anyOf', 'oneOf', 'allOf'] as const).find((key) => onlyBranch(current[key]));
    if (!wrapper) return current;
    const { [wrapper]: branches, ...beside } = current;
    current = { ...onlyBranch(branches), ...beside };
  }
  return current;
}
