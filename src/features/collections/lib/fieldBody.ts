import type { FormDataItem, HttpRequest } from '@/types';

/** Field-based bodies keep their fields in `formData`; `raw` is empty or stale. */
export function fieldBodyItems(body: HttpRequest['body']): FormDataItem[] | null {
  if (body.type !== 'form-data' && body.type !== 'x-www-form-urlencoded') return null;
  return body.formData?.length ? body.formData : null;
}
