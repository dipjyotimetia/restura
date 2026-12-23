/**
 * Which response-variable rows count. Kept apart from `response-variables.ts` so
 * exporters, editors and Electron main can ask without loading the script sandbox.
 */
import type { ResponseVariable } from '../types/scripts';

/** True when the request sets at least one variable from its response. */
export function hasResponseVariables(
  request: { responseVariables?: readonly ResponseVariable[] | undefined } | undefined
): boolean {
  return activeResponseVariables(request?.responseVariables).length > 0;
}

/** The rows worth saving or exporting: everything but untouched blank ones. */
export function filledResponseVariables(
  rows: readonly ResponseVariable[] | undefined
): ResponseVariable[] {
  return (rows ?? []).filter((r) => r.name.trim() !== '' || r.expression.trim() !== '');
}

/** One `name (scope) = expression` line per row, for a review card. */
export function listResponseVariables(rows: readonly ResponseVariable[] | undefined): string {
  return filledResponseVariables(rows)
    .map((r) => `${r.name} (${r.scope}) = ${r.expression}`)
    .join('\n');
}

/** The rows a send evaluates: enabled, with a name and an expression. */
export function activeResponseVariables(
  rows: readonly ResponseVariable[] | undefined
): ResponseVariable[] {
  return (rows ?? []).filter((r) => r.enabled && r.name.trim() && r.expression.trim());
}
