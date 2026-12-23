import type { HttpRequest } from '@/types';
import type { BrunoExportWarning } from './bruno-exporter';

/** The `vars:post-response` block, or nothing when the request sets no variables. */
export function brunoResponseVariables(request: HttpRequest): Record<string, unknown> {
  if (!request.responseVariables?.length) return {};
  return {
    vars: {
      res: request.responseVariables.map((v) => ({
        name: v.name,
        value: v.expression,
        enabled: v.enabled,
        // Bruno has two scopes: this request (`local`) and the session.
        local: v.scope === 'request',
      })),
    },
  };
}

/** What Bruno can't hold: a value kept in the environment or the collection. */
export function brunoResponseVariableLosses(
  request: HttpRequest,
  path: string,
  itemName: string
): BrunoExportWarning[] {
  const kept = request.responseVariables?.some(
    (v) => v.scope === 'environment' || v.scope === 'collection'
  );
  if (!kept) return [];
  return [
    {
      kind: 'lossy-field',
      path,
      itemName,
      message: 'the environment / collection scope of response variables (kept for the session)',
    },
  ];
}
