import type { RequestBody } from '../types';
import { isOcRowEnabled } from './spec-body';

type FormRow = NonNullable<RequestBody['formData']>[number];

/**
 * Converts an OpenCollection `multipartForm` / `formUrlEncoded` block to form rows.
 * Form parts are carried through as written (they round-trip the internal row
 * shape), except `enabled`: like headers/params (`kvToInternal`), a row written
 * without the flag is enabled. The send rule keeps only truthy-`enabled` rows,
 * so leaving it unset would silently drop the row in every harness.
 */
export function formRowsToInternal(form: unknown): FormRow[] {
  const parts = (form as { parts?: unknown } | null | undefined)?.parts;
  if (!Array.isArray(parts)) return [];
  return parts.map((part) => {
    const source = (part && typeof part === 'object' ? part : {}) as FormRow & { name?: unknown };
    // A hand-written part may be keyed `name`, like every other OC row. A row
    // with no string key would break redaction and the form editor.
    const key = [source.key, source.name].find((v) => typeof v === 'string');
    const row: FormRow =
      typeof source.key === 'string' ? source : { ...source, key: String(key ?? '') };
    return row.enabled === undefined ? { ...row, enabled: isOcRowEnabled(row) } : row;
  });
}
