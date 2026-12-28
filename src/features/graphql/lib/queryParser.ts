import { parseJsonLossless } from '@shared/graphql/lossless-json';
import {
  buildGraphQLRequestBody,
  listGraphQLOperations,
  selectGraphQLOperation,
} from '@shared/graphql/operations';
import { parseValue, valueFromASTUntyped } from 'graphql';
import type { GraphQLVariable } from '../types';

export { buildGraphQLRequestBody };

/**
 * Variable definitions of the selected operation (`operationName`, default:
 * the first operation), read from the AST. While the document doesn't parse,
 * falls back to a text scan so the variables template still tracks typing.
 */
export function parseVariables(query: string, operationName?: string | null): GraphQLVariable[] {
  const doc = listGraphQLOperations(query);
  if (doc.parsed) {
    return selectGraphQLOperation(doc.operations, operationName)?.variables ?? [];
  }
  return scanVariables(query);
}

// Text-scan fallback for documents that don't parse yet.
function scanVariables(query: string): GraphQLVariable[] {
  const variables: GraphQLVariable[] = [];

  // Match operation definitions with variables
  // Pattern: query/mutation/subscription Name($var1: Type!, $var2: Type = default)
  const operationPattern = /(?:query|mutation|subscription)\s*\w*\s*\(([^)]+)\)/g;

  for (const match of query.matchAll(operationPattern)) {
    const variablesString = match[1];
    if (variablesString) {
      const parsedVars = parseVariableDefinitions(variablesString);
      variables.push(...parsedVars);
    }
  }

  return variables;
}

// Parse variable definitions string like "$var1: Type!, $var2: Type = default"
function parseVariableDefinitions(defString: string): GraphQLVariable[] {
  const variables: GraphQLVariable[] = [];

  // Split by comma but respect nested types like [String!]!
  const varDefs = splitVariableDefinitions(defString);

  for (const def of varDefs) {
    const variable = parseVariableDefinition(def.trim());
    if (variable) {
      variables.push(variable);
    }
  }

  return variables;
}

// Split variable definitions respecting brackets
function splitVariableDefinitions(defString: string): string[] {
  const defs: string[] = [];
  let current = '';
  let depth = 0;

  for (const char of defString) {
    if (char === '[') {
      depth++;
      current += char;
    } else if (char === ']') {
      depth--;
      current += char;
    } else if (char === ',' && depth === 0) {
      if (current.trim()) {
        defs.push(current.trim());
      }
      current = '';
    } else {
      current += char;
    }
  }

  if (current.trim()) {
    defs.push(current.trim());
  }

  return defs;
}

// Parse single variable definition like "$var: Type! = default"
function parseVariableDefinition(def: string): GraphQLVariable | null {
  // Pattern: $name: Type = defaultValue
  const pattern = /^\$(\w+)\s*:\s*([^=]+?)(?:\s*=\s*(.+))?$/;
  const match = pattern.exec(def);

  if (!match) {
    return null;
  }

  const [, name, typeStr, defaultValue] = match;

  if (!name || !typeStr) {
    return null;
  }

  const type = typeStr.trim();
  const isRequired = type.endsWith('!');

  const trimmedDefault = defaultValue?.trim();
  return {
    name,
    type,
    isRequired,
    ...(trimmedDefault !== undefined && { defaultValue: trimmedDefault }),
  };
}

// Generate default value for a variable based on its type
export function generateDefaultValue(type: string): unknown {
  // Remove non-null markers
  const baseType = type.replace(/!/g, '').trim();

  // Check for list type
  if (baseType.startsWith('[')) {
    return [];
  }

  // Check for common scalar types
  switch (baseType) {
    case 'String':
      return '';
    case 'Int':
      return 0;
    case 'Float':
      return 0.0;
    case 'Boolean':
      return false;
    case 'ID':
      return '';
    default:
      // For custom types, return empty object
      return {};
  }
}

/** A default value's GraphQL literal as JSON: `{tags: [RED]}` → `{ tags: ['RED'] }`. */
function defaultLiteralToJson(literal: string): unknown {
  try {
    return valueFromASTUntyped(parseValue(literal));
  } catch {
    return undefined;
  }
}

/**
 * JSON template for an operation's variables: declared defaults and a blank for
 * every required variable. An optional variable without a default is left out,
 * because a made-up value for it (`0`, or `{}` for an enum) would be sent.
 */
export function generateVariablesTemplate(variables: GraphQLVariable[]): string {
  const template: Record<string, unknown> = {};
  for (const variable of variables) {
    if (variable.defaultValue) {
      // A literal that doesn't parse yet is skipped (undefined is not serialised).
      template[variable.name] = defaultLiteralToJson(variable.defaultValue);
    } else if (variable.isRequired) {
      template[variable.name] = generateDefaultValue(variable.type);
    }
  }
  return JSON.stringify(template, null, 2);
}

/**
 * Re-scope a variables JSON object to `variables` (the selected operation's
 * definitions): values for shared names are kept, missing ones get their
 * template value, if any, and the rest are dropped. Returns null — leave the editor alone —
 * when the current text isn't a JSON object or nothing would change.
 */
export function scopeVariablesToOperation(
  current: string,
  variables: GraphQLVariable[]
): string | null {
  let parsed: unknown;
  try {
    // Values are written back below, so an ID past 2^53 must not be rounded.
    parsed = parseJsonLossless(current.trim() || '{}');
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const existing = parsed as Record<string, unknown>;
  const defaults = JSON.parse(generateVariablesTemplate(variables)) as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const v of variables) {
    if (Object.hasOwn(existing, v.name)) next[v.name] = existing[v.name];
    else if (Object.hasOwn(defaults, v.name)) next[v.name] = defaults[v.name];
  }
  const names = Object.keys(next);
  const unchanged =
    names.length === Object.keys(existing).length &&
    names.every((name) => Object.hasOwn(existing, name));
  return unchanged ? null : JSON.stringify(next, null, 2);
}
