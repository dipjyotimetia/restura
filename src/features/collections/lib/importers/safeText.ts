import { YAML_IMPORT_SCHEMA } from '@shared/yaml/import-schema';
import { load } from 'js-yaml';

/** Same ceiling as the HAR importer's `MAX_INPUT_BYTES`. */
export const MAX_IMPORT_TEXT_BYTES = 16 * 1024 * 1024;
/** Visit budget for the expanded YAML tree (aliases share references, so a walk re-visits them). */
export const MAX_YAML_NODE_VISITS = 1_000_000;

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
export function loadYamlBounded(text: string): unknown {
  assertImportTextSize(text);
  const parsed = load(text, { schema: YAML_IMPORT_SCHEMA });
  assertBoundedYaml(parsed);
  return parsed;
}

/** Size-capped JSON parse for imports. */
export function parseJsonBounded(text: string): unknown {
  assertImportTextSize(text);
  return JSON.parse(text);
}

/** Parse a picked import file by extension (YAML / text formats / JSON). */
export function parseImportFileContent(text: string, fileName: string): unknown {
  assertImportTextSize(text);
  if (fileName.endsWith('.yaml') || fileName.endsWith('.yml')) return loadYamlBounded(text);
  if (/\.(bru|http|rest|har)$/.test(fileName)) return text;
  return parseJsonBounded(text);
}

/** Pasted text has no filename to sniff — try JSON first, then YAML. */
export function parseImportPastedContent(text: string, type: string): unknown {
  assertImportTextSize(text);
  if (type === 'bruno' || type === 'http' || type === 'curl' || type === 'har') return text;
  try {
    return JSON.parse(text);
  } catch {
    return loadYamlBounded(text);
  }
}
