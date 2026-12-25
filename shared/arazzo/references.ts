/**
 * Reusable Object (`reference: $components.<group>.<name>`) and JSON Schema
 * `$ref: '#/components/inputs/<name>'` resolution, plus the step-over-workflow
 * override rule for parameters and actions.
 */

import { isRecord } from '../object-keys';
import type {
  ArazzoAction,
  ArazzoDocument,
  ArazzoParameter,
  ArazzoReusable,
  ArazzoWorkflow,
} from './document';
import { resolveJsonPointer } from './expression';

export function isReusable(value: unknown): value is ArazzoReusable {
  return isRecord(value) && typeof value.reference === 'string';
}

type ComponentGroup = 'parameters' | 'successActions' | 'failureActions';

/** The entry `reference` names in `map` (`components[group]`), re-checked as the document may be malformed. */
function component<T extends ArazzoParameter | ArazzoAction>(
  map: Record<string, T> | undefined,
  group: ComponentGroup,
  reference: string
): T | undefined {
  const prefix = `$components.${group}.`;
  if (!reference.startsWith(prefix)) return undefined;
  const name = reference.slice(prefix.length);
  if (!isRecord(map) || !Object.hasOwn(map, name)) return undefined;
  const value = map[name];
  return isRecord(value) ? value : undefined;
}

export function resolveParameter(
  entry: ArazzoParameter | ArazzoReusable,
  document: ArazzoDocument
): ArazzoParameter | undefined {
  if (!isReusable(entry)) return entry;
  const base = component(document.components?.parameters, 'parameters', entry.reference);
  if (!base) return undefined;
  return {
    ...base,
    ...('value' in entry ? { value: entry.value } : {}),
  };
}

export function resolveAction(
  entry: ArazzoAction | ArazzoReusable,
  document: ArazzoDocument,
  group: 'successActions' | 'failureActions'
): ArazzoAction | undefined {
  if (!isReusable(entry)) return entry;
  return component(document.components?.[group], group, entry.reference);
}

/** Step entries override workflow entries with the same key but cannot remove them. */
export function mergeOverrides<T>(
  workflowEntries: readonly T[],
  stepEntries: readonly T[],
  key: (entry: T) => string
): T[] {
  const stepKeys = new Set(stepEntries.map(key));
  return [...stepEntries, ...workflowEntries.filter((entry) => !stepKeys.has(key(entry)))];
}

export function parameterKey(parameter: ArazzoParameter): string {
  return `${parameter.in ?? ''}:${parameter.name}`;
}

/** Effective parameters of a step: workflow-level parameters overridden by the step's. */
export function effectiveParameters(
  document: ArazzoDocument,
  workflow: ArazzoWorkflow,
  entries: ReadonlyArray<ArazzoParameter | ArazzoReusable> | undefined
): ArazzoParameter[] {
  const resolve = (list: ReadonlyArray<ArazzoParameter | ArazzoReusable> | undefined) =>
    (list ?? [])
      .map((entry) => resolveParameter(entry, document))
      .filter((entry): entry is ArazzoParameter => entry !== undefined);
  return mergeOverrides(resolve(workflow.parameters), resolve(entries), parameterKey);
}

export function effectiveActions(
  document: ArazzoDocument,
  workflowEntries: ReadonlyArray<ArazzoAction | ArazzoReusable> | undefined,
  stepEntries: ReadonlyArray<ArazzoAction | ArazzoReusable> | undefined,
  group: 'successActions' | 'failureActions'
): ArazzoAction[] {
  const resolve = (list: ReadonlyArray<ArazzoAction | ArazzoReusable> | undefined) =>
    (list ?? [])
      .map((entry) => resolveAction(entry, document, group))
      .filter((entry): entry is ArazzoAction => entry !== undefined);
  return mergeOverrides(resolve(workflowEntries), resolve(stepEntries), (action) => action.name);
}

/**
 * Inlines local `#/components/inputs/...` `$ref`s of a workflow's inputs
 * schema. Non-local refs are left in place (the schema checker treats them
 * as annotations) and listed in `external`.
 */
export function resolveInputsSchema(
  document: ArazzoDocument,
  schema: unknown
): { schema: unknown; missing: string[]; external: string[] } {
  const missing: string[] = [];
  const external: string[] = [];
  const visit = (value: unknown, depth: number): unknown => {
    if (depth > 32) return value;
    if (Array.isArray(value)) return value.map((item) => visit(item, depth + 1));
    if (!isRecord(value)) return value;
    if (typeof value.$ref === 'string') {
      if (!value.$ref.startsWith('#/')) {
        external.push(value.$ref);
        return value;
      }
      const target = resolveJsonPointer(document, value.$ref.slice(1));
      if (target === undefined) {
        missing.push(value.$ref);
        return {};
      }
      const { $ref: _ref, ...siblings } = value;
      const resolved = visit(target, depth + 1);
      return isRecord(resolved)
        ? { ...resolved, ...(visit(siblings, depth + 1) as object) }
        : resolved;
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = visit(item, depth + 1);
    return out;
  };
  return { schema: visit(schema, 0), missing, external };
}

/** `inputs` with the schema's `default` for every property that was not given, at any depth. */
export function withInputDefaults(
  schema: unknown,
  inputs: Record<string, unknown>
): Record<string, unknown> {
  if (!isRecord(schema)) return inputs;
  const out = { ...inputs };
  for (const [name, property] of Object.entries(
    isRecord(schema.properties) ? schema.properties : {}
  )) {
    const given = Object.hasOwn(out, name) ? out[name] : undefined;
    if (isRecord(given)) out[name] = withInputDefaults(property, given);
    else if (given === undefined && isRecord(property) && property.default !== undefined) {
      out[name] = structuredClone(property.default);
    }
  }
  return Array.isArray(schema.allOf)
    ? schema.allOf.reduce<Record<string, unknown>>((all, part) => withInputDefaults(part, all), out)
    : out;
}
