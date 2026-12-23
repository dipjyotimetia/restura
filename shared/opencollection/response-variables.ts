import { v4 as uuid } from 'uuid';
import type { ResponseVariable, ResponseVariableScope } from '../types';

/**
 * Response variables ↔ OpenCollection `runtime.actions` (`set-variable`,
 * `after-response`). Bruno writes its post-response variables the same way.
 */

const SCOPES: ReadonlySet<string> = new Set<ResponseVariableScope>([
  'runtime',
  'request',
  'environment',
  'collection',
]);

function descriptionText(raw: unknown): string | undefined {
  if (typeof raw === 'string') return raw || undefined;
  const content = (raw as { content?: unknown } | null | undefined)?.content;
  return typeof content === 'string' ? content || undefined : undefined;
}

/** The rows Restura can run; anything else is counted so the import can say so. */
export function responseVariablesFromOC(runtime: unknown): {
  rows: ResponseVariable[];
  unsupported: number;
} {
  const actions = (runtime as { actions?: unknown } | null | undefined)?.actions;
  const rows: ResponseVariable[] = [];
  let unsupported = 0;
  for (const raw of Array.isArray(actions) ? actions : []) {
    const action = (raw ?? {}) as Record<string, unknown>;
    const selector = (action.selector ?? {}) as Record<string, unknown>;
    const variable = (action.variable ?? {}) as Record<string, unknown>;
    if (
      action.type !== 'set-variable' ||
      (action.phase ?? 'after-response') !== 'after-response' ||
      selector.method !== 'jsonq' ||
      typeof selector.expression !== 'string' ||
      typeof variable.name !== 'string' ||
      !SCOPES.has(String(variable.scope))
    ) {
      unsupported += 1;
      continue;
    }
    const description = descriptionText(action.description);
    rows.push({
      id: uuid(),
      name: variable.name,
      expression: selector.expression,
      scope: variable.scope as ResponseVariableScope,
      enabled: action.disabled !== true,
      ...(description ? { description } : {}),
    });
  }
  return { rows, unsupported };
}

/** `runtime.actions`, or undefined when there are none. Half-typed blank rows are left out. */
export function responseVariablesToOC(
  rows: readonly ResponseVariable[] | undefined
): Array<Record<string, unknown>> | undefined {
  const actions = (rows ?? [])
    .filter((row) => row.name.trim() !== '' || row.expression.trim() !== '')
    .map((row) => ({
      type: 'set-variable',
      ...(row.description ? { description: row.description } : {}),
      phase: 'after-response',
      selector: { expression: row.expression, method: 'jsonq' },
      variable: { name: row.name, scope: row.scope },
      ...(row.enabled ? {} : { disabled: true }),
    }));
  return actions.length > 0 ? actions : undefined;
}
