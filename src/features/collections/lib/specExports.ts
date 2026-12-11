import { isConfiguredAuth } from '@shared/auth/inheritance';
import type { Collection, CollectionItem } from '@/types';
import { exportToHAR, exportToOpenAPI } from './exporters';

/**
 * HAR and OpenAPI from the collection Export menu (#916). Both formats only
 * describe HTTP requests, and neither carries Restura's auth settings, so
 * what is left out is reported instead of dropped quietly.
 */
export interface SpecExport {
  data: object;
  warnings: string[];
}

function leftOut(collection: Collection, format: 'HAR' | 'OpenAPI'): string[] {
  let nonHttp = 0;
  let authed = isConfiguredAuth(collection.auth);
  const visit = (items: readonly CollectionItem[]) => {
    for (const item of items) {
      if (item.type === 'folder') {
        if (isConfiguredAuth(item.auth)) authed = true;
        visit(item.items ?? []);
      } else if (item.request?.type !== 'http') {
        if (item.request) nonHttp++;
      } else if (isConfiguredAuth(item.request.auth)) {
        authed = true;
      }
    }
  };
  visit(collection.items);
  const warnings: string[] = [];
  if (nonHttp > 0) {
    warnings.push(
      `${format} only describes HTTP requests: ${nonHttp} other request${nonHttp === 1 ? ' was' : 's were'} left out`
    );
  }
  if (authed) warnings.push(`${format} export doesn't include auth settings`);
  return warnings;
}

export function exportCollectionAsHar(collection: Collection): SpecExport {
  return { data: exportToHAR(collection), warnings: leftOut(collection, 'HAR') };
}

export function exportCollectionAsOpenApi(collection: Collection): SpecExport {
  const warnings: string[] = [];
  const data = exportToOpenAPI(collection, warnings);
  return { data, warnings: [...leftOut(collection, 'OpenAPI'), ...warnings] };
}
