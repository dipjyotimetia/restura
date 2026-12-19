/**
 * Arazzo Description parsing and serialisation (Arazzo 1.0.x and 1.1.x).
 *
 * The stored form of an imported document is the parsed document itself,
 * never rewritten: unsupported constructs and `x-*` extensions survive an
 * import/export round trip and are reported by `validateArazzoDocument`.
 * Spec: https://spec.openapis.org/arazzo/latest.html
 */
import { dump, JSON_SCHEMA, load } from 'js-yaml';

export type ArazzoSourceType = 'openapi' | 'asyncapi' | 'arazzo';

export interface ArazzoSourceDescription {
  name: string;
  url: string;
  type?: ArazzoSourceType | string;
  [extension: string]: unknown;
}

/** Arazzo Expression Type Object, or the plain type string. */
export type ArazzoExpressionType = string | { type: string; version?: string };

export interface ArazzoCriterion {
  context?: string;
  condition: string;
  type?: ArazzoExpressionType;
  [extension: string]: unknown;
}

export interface ArazzoSelector {
  context: string;
  selector: string;
  type: ArazzoExpressionType;
}

export interface ArazzoParameter {
  name: string;
  in?: 'path' | 'query' | 'querystring' | 'header' | 'cookie' | string;
  value: unknown;
  [extension: string]: unknown;
}

export interface ArazzoReusable {
  reference: string;
  value?: unknown;
}

export interface ArazzoPayloadReplacement {
  target: string;
  targetSelectorType?: ArazzoExpressionType;
  value: unknown;
}

export interface ArazzoRequestBody {
  contentType?: string;
  payload?: unknown;
  replacements?: ArazzoPayloadReplacement[];
  [extension: string]: unknown;
}

export interface ArazzoAction {
  name: string;
  type: 'end' | 'goto' | 'retry' | string;
  stepId?: string;
  workflowId?: string;
  parameters?: Array<ArazzoParameter | ArazzoReusable>;
  criteria?: ArazzoCriterion[];
  retryAfter?: number;
  retryLimit?: number;
  [extension: string]: unknown;
}

export interface ArazzoStep {
  stepId: string;
  description?: string;
  operationId?: string;
  operationPath?: string;
  channelPath?: string;
  workflowId?: string;
  action?: 'send' | 'receive' | string;
  correlationId?: string;
  timeout?: number;
  dependsOn?: string[];
  parameters?: Array<ArazzoParameter | ArazzoReusable>;
  requestBody?: ArazzoRequestBody;
  successCriteria?: ArazzoCriterion[];
  onSuccess?: Array<ArazzoAction | ArazzoReusable>;
  onFailure?: Array<ArazzoAction | ArazzoReusable>;
  outputs?: Record<string, unknown>;
  [extension: string]: unknown;
}

export interface ArazzoWorkflow {
  workflowId: string;
  summary?: string;
  description?: string;
  inputs?: unknown;
  dependsOn?: string[];
  steps: ArazzoStep[];
  successActions?: Array<ArazzoAction | ArazzoReusable>;
  failureActions?: Array<ArazzoAction | ArazzoReusable>;
  outputs?: Record<string, unknown>;
  parameters?: Array<ArazzoParameter | ArazzoReusable>;
  [extension: string]: unknown;
}

export interface ArazzoComponents {
  inputs?: Record<string, unknown>;
  parameters?: Record<string, ArazzoParameter>;
  successActions?: Record<string, ArazzoAction>;
  failureActions?: Record<string, ArazzoAction>;
  [extension: string]: unknown;
}

export interface ArazzoDocument {
  arazzo: string;
  $self?: string;
  info: { title: string; version: string; summary?: string; description?: string };
  sourceDescriptions: ArazzoSourceDescription[];
  workflows: ArazzoWorkflow[];
  components?: ArazzoComponents;
  [extension: string]: unknown;
}

export const ARAZZO_SUPPORTED_VERSION = /^1\.[01]\.\d+$/;

/** Hostile-input bounds for an imported description. */
export const MAX_ARAZZO_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_ARAZZO_DEPTH = 64;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** The message of a thrown value, whatever was thrown. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_ARAZZO_NODES = 200_000;

/**
 * Throws when a parsed tree carries prototype-polluting keys, is too deep or
 * too large, or reuses a node. js-yaml returns one shared object for every
 * alias of an anchor, so a few hundred bytes of nested aliases ("billion
 * laughs") expand exponentially in any later walk or JSON.stringify; a reused
 * node is refused before anything walks it twice.
 */
export function assertSafeTree(value: unknown, label: string): void {
  const seen = new WeakSet<object>();
  let nodes = 0;
  const walk = (item: unknown, depth: number): void => {
    if (depth > MAX_ARAZZO_DEPTH) throw new Error(`${label} is nested too deeply.`);
    if (typeof item !== 'object' || item === null) return;
    if (seen.has(item)) {
      throw new Error(`${label} reuses a node through a YAML alias; aliases are not supported.`);
    }
    seen.add(item);
    nodes += 1;
    if (nodes > MAX_ARAZZO_NODES)
      throw new Error(`${label} has more than ${MAX_ARAZZO_NODES} nodes.`);
    if (Array.isArray(item)) {
      for (const child of item) walk(child, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(item)) {
      if (FORBIDDEN_KEYS.has(key)) throw new Error(`${label} contains a forbidden key '${key}'.`);
      walk(child, depth + 1);
    }
  };
  walk(value, 0);
}

/** Parses a JSON or YAML document with the JSON schema (no YAML-only types). */
export function parseStructuredText(source: string, label: string): unknown {
  if (source.length > MAX_ARAZZO_SOURCE_BYTES) {
    throw new Error(`${label} is larger than ${MAX_ARAZZO_SOURCE_BYTES} bytes.`);
  }
  let parsed: unknown;
  try {
    parsed = load(source, { schema: JSON_SCHEMA, json: true });
  } catch (error) {
    throw new Error(`${label} is not valid YAML or JSON: ${errorText(error)}`);
  }
  assertSafeTree(parsed, label);
  return parsed;
}

/** True when the text looks like an Arazzo Description (has a top-level `arazzo` key). */
export function looksLikeArazzo(value: unknown): boolean {
  return isRecord(value) && typeof value.arazzo === 'string';
}

/**
 * Parses an Arazzo Description. Throws only when the input is not an Arazzo
 * document at all; structural problems are reported by validation instead.
 */
export function parseArazzoDocument(source: string): ArazzoDocument {
  const parsed = parseStructuredText(source, 'Arazzo description');
  if (!looksLikeArazzo(parsed)) {
    throw new Error('Not an Arazzo description: the top-level `arazzo` version field is missing.');
  }
  return parsed as ArazzoDocument;
}

export function cloneArazzoDocument<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Serialises the stored document unchanged; comments and YAML anchors are not kept. */
export function serializeArazzo(document: ArazzoDocument, format: 'yaml' | 'json'): string {
  if (format === 'json') return `${JSON.stringify(document, null, 2)}\n`;
  return dump(document, { noRefs: true, lineWidth: -1, sortKeys: false, schema: JSON_SCHEMA });
}
