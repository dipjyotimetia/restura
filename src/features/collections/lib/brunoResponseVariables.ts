import { filledResponseVariables } from '@shared/scripts/response-variable-rows';
import type { HttpRequest, ResponseVariable } from '@/types';
import type { BrunoExportWarning } from './bruno-exporter';

/** A name the `.bru` grammar can hold; any other makes the whole file unreadable. */
const BRUNO_NAME = /^[\w.-]+$/;

const writable = (row: ResponseVariable) =>
  BRUNO_NAME.test(row.name.trim()) && !/[\r\n]/.test(row.expression.trim());

/** The `vars:post-response` block, or nothing when the request sets no variables. */
export function brunoResponseVariables(request: HttpRequest): Record<string, unknown> {
  const rows = filledResponseVariables(request.responseVariables).filter(writable);
  if (rows.length === 0) return {};
  return {
    vars: {
      res: rows.map((v) => ({
        name: v.name.trim(),
        value: v.expression.trim(),
        enabled: v.enabled,
        // Bruno has two scopes: this request (`local`) and the session.
        local: v.scope === 'request',
      })),
    },
  };
}

/** What Bruno can't hold: a value kept in the environment or the collection, some names, notes. */
export function brunoResponseVariableLosses(
  request: HttpRequest,
  path: string,
  itemName: string
): BrunoExportWarning[] {
  const rows = filledResponseVariables(request.responseVariables);
  const kept = rows.filter(writable);
  const losses = [
    ...(rows.length > kept.length
      ? [
          'response variables with a multi-line expression, or a name with characters other than letters, digits, _ . -',
        ]
      : []),
    ...(kept.some((v) => v.scope === 'environment' || v.scope === 'collection')
      ? ['the environment or collection scope of response variables (kept for the session)']
      : []),
    ...(kept.some((v) => v.description) ? ['response variable descriptions'] : []),
  ];
  return losses.map((message) => ({ kind: 'lossy-field', path, itemName, message }));
}
