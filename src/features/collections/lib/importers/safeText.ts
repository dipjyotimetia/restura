import { YAML_IMPORT_SCHEMA } from '@shared/yaml/import-schema';
import { defineScalarTag, intCoreTag, load } from 'js-yaml';
import { LosslessNumber, parseJsonLossless } from '@/lib/shared/losslessJson';

/** Same ceiling as the HAR importer's `MAX_INPUT_BYTES`. */
export const MAX_IMPORT_TEXT_BYTES = 16 * 1024 * 1024;
/** Visit budget for the expanded YAML tree (aliases share references, so a walk re-visits them). */
export const MAX_YAML_NODE_VISITS = 1_000_000;

/** {@link YAML_IMPORT_SCHEMA}, with integers a double would round read as `LosslessNumber`. */
export const YAML_LOSSLESS_IMPORT_SCHEMA = YAML_IMPORT_SCHEMA.withTags(
  defineScalarTag<unknown>(intCoreTag.tagName, {
    ...intCoreTag,
    represent: String,
    resolve: (source, isExplicit, tagName) => {
      const value = intCoreTag.resolve(source, isExplicit, tagName);
      return typeof value === 'number' &&
        !Number.isSafeInteger(value) &&
        /^-?[1-9]\d*$/.test(source)
        ? new LosslessNumber(source)
        : value;
    },
  })
);

/** Formats whose importers take a `LosslessNumber` for an ID JavaScript would round. */
const LOSSLESS_TYPES: ReadonlySet<string> = new Set(['openapi', 'insomnia']);

/** Reject import text over the byte cap before any JSON/YAML parsing. */
export function assertImportTextSize(text: string): void {
  // UTF-8 is at most 3 bytes per UTF-16 code unit, so short strings need no encode.
  if (text.length * 3 <= MAX_IMPORT_TEXT_BYTES) return;
  if (new TextEncoder().encode(text).byteLength > MAX_IMPORT_TEXT_BYTES) {
    throw new Error(
      `Import file is too large (limit ${MAX_IMPORT_TEXT_BYTES / (1024 * 1024)} MB).`
    );
  }
}

/**
 * js-yaml resolves aliases to shared references, so a "billion laughs" document
 * parses instantly but explodes on the first walk/serialise. Walk the result
 * with a visit budget and refuse documents whose expanded size is unreasonable.
 */
function assertBoundedYaml(value: unknown): void {
  let visits = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    if (++visits > MAX_YAML_NODE_VISITS) {
      throw new Error('YAML import rejected: alias expansion is too large.');
    }
    if (Array.isArray(node)) for (const child of node) stack.push(child);
    else for (const child of Object.values(node)) stack.push(child);
  }
}

/** Size-capped, alias-expansion-guarded YAML load for imports. */
export function loadYamlBounded(text: string, type = ''): unknown {
  assertImportTextSize(text);
  const parsed = load(text, {
    schema: LOSSLESS_TYPES.has(type) ? YAML_LOSSLESS_IMPORT_SCHEMA : YAML_IMPORT_SCHEMA,
  });
  assertBoundedYaml(parsed);
  return parsed;
}

/** Size-capped JSON parse for imports. */
export function parseJsonBounded(text: string, type = ''): unknown {
  assertImportTextSize(text);
  return LOSSLESS_TYPES.has(type) ? parseJsonLossless(text) : JSON.parse(text);
}

/** Parse a picked import file by extension (YAML / text formats / JSON). */
export function parseImportFileContent(text: string, fileName: string, type?: string): unknown {
  assertImportTextSize(text);
  if (fileName.endsWith('.yaml') || fileName.endsWith('.yml')) return loadYamlBounded(text, type);
  if (/\.(bru|http|rest|har)$/.test(fileName)) return text;
  return parseJsonBounded(text, type);
}

/** Pasted text has no filename to sniff — try JSON first, then YAML. */
export function parseImportPastedContent(text: string, type: string): unknown {
  assertImportTextSize(text);
  if (type === 'bruno' || type === 'http' || type === 'curl' || type === 'har') return text;
  try {
    return parseJsonBounded(text, type);
  } catch {
    return loadYamlBounded(text, type);
  }
}
