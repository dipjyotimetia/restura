import { buildRequestBody } from '@shared/protocol/body-builder';
import type { RequestBody } from '@/types';

/**
 * Bytes of the body as typed (variables not filled in), or 0 when there is none.
 * Undefined for a multipart body: its size depends on the files and the boundary
 * the send adds. `raw` outlives a switch of body type, so the type decides first.
 */
export function bodySize(body: RequestBody): number | undefined {
  switch (body.type) {
    case 'none':
      return 0;
    case 'form-data':
    case 'multipart-mixed':
      return undefined;
    case 'x-www-form-urlencoded': {
      const formData = (body.formData ?? [])
        .filter((row) => row.enabled && row.key)
        .map((row) => ({ name: row.key, value: row.value }));
      const built = buildRequestBody({ bodyType: 'form-urlencoded', formData }).body;
      return typeof built === 'string' ? new Blob([built]).size : 0;
    }
    case 'binary': {
      const base64 = body.raw ?? '';
      return Math.floor((base64.replace(/=+$/, '').length * 3) / 4);
    }
    default:
      return body.raw ? new Blob([body.raw]).size : 0;
  }
}
