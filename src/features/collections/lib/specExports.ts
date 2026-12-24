import { isConfiguredAuth } from '@shared/auth/inheritance';
import type { Collection, CollectionItem } from '@/types';
import { exportToHAR, exportToOpenAPI } from './exporters';

/**
 * HAR and OpenAPI from the collection Export menu (#916). Both formats only
 * describe HTTP requests, so what is left out is reported instead of dropped
 * quietly. HAR carries no auth. OpenAPI names each request's own auth scheme
 * (never its credentials), with the schemes declared under `components`.
 */
export interface SpecExport {
  data: object;
  warnings: string[];
}

interface Scan {
  nonHttp: number;
  /** A request has its own configured auth. */
  requestAuth: boolean;
  /** A folder or the collection has configured auth (inherited at send time). */
  inheritedAuth: boolean;
  /** The first API key definition, which names the spec's `apiKey` scheme. */
  apiKey?: { name: string; in: 'header' | 'query' };
  apiKeyNames: Set<string>;
}

function scan(collection: Collection): Scan {
  const result: Scan = {
    nonHttp: 0,
    requestAuth: false,
    inheritedAuth: isConfiguredAuth(collection.auth),
    apiKeyNames: new Set(),
  };
  const visit = (items: readonly CollectionItem[]) => {
    for (const item of items) {
      if (item.type === 'folder') {
        if (isConfiguredAuth(item.auth)) result.inheritedAuth = true;
        visit(item.items ?? []);
      } else if (item.request?.type !== 'http') {
        if (item.request) result.nonHttp++;
      } else {
        const auth = item.request.auth;
        if (isConfiguredAuth(auth)) result.requestAuth = true;
        if (auth.type === 'api-key' && auth.apiKey) {
          const ref = `${auth.apiKey.in}:${auth.apiKey.key}`;
          result.apiKeyNames.add(ref);
          result.apiKey ??= { name: auth.apiKey.key, in: auth.apiKey.in };
        }
      }
    }
  };
  visit(collection.items);
  return result;
}

function nonHttpWarning(found: Scan, format: 'HAR' | 'OpenAPI'): string[] {
  if (found.nonHttp === 0) return [];
  const n = found.nonHttp;
  return [
    `${format} only describes HTTP requests: ${n} other request${n === 1 ? ' was' : 's were'} left out`,
  ];
}

/** The security scheme each `security` name the OpenAPI exporter writes refers to. */
function securitySchemes(found: Scan): Record<string, object> {
  return {
    bearerAuth: { type: 'http', scheme: 'bearer' },
    basicAuth: { type: 'http', scheme: 'basic' },
    apiKey: {
      type: 'apiKey',
      in: found.apiKey?.in ?? 'header',
      name: found.apiKey?.name || 'X-API-Key',
    },
  };
}

/** Adds `components.securitySchemes` for every scheme an operation names (OAS 3.0 requires it). */
function withSecuritySchemes(data: object, found: Scan): object {
  const doc = data as { paths?: Record<string, Record<string, { security?: object[] }>> };
  const used = new Set<string>();
  for (const operations of Object.values(doc.paths ?? {})) {
    for (const operation of Object.values(operations)) {
      for (const requirement of operation.security ?? []) {
        for (const name of Object.keys(requirement)) used.add(name);
      }
    }
  }
  if (used.size === 0) return data;
  const all = securitySchemes(found) as Record<string, object>;
  const schemes = Object.fromEntries(
    [...used].filter((name) => all[name]).map((name) => [name, all[name]])
  );
  return { ...data, components: { securitySchemes: schemes } };
}

export function exportCollectionAsHar(collection: Collection): SpecExport {
  const found = scan(collection);
  const warnings = nonHttpWarning(found, 'HAR');
  if (found.requestAuth || found.inheritedAuth) {
    warnings.push("HAR export doesn't include auth settings");
  }
  return { data: exportToHAR(collection, warnings), warnings };
}

export function exportCollectionAsOpenApi(collection: Collection): SpecExport {
  const found = scan(collection);
  const warnings = nonHttpWarning(found, 'OpenAPI');
  if (found.inheritedAuth) {
    warnings.push(
      "OpenAPI export names only each request's own auth scheme: folder and collection auth are left out"
    );
  }
  if (found.apiKeyNames.size > 1) {
    warnings.push(
      `OpenAPI export describes one API key scheme (${found.apiKey?.name}); requests that use another key name share it`
    );
  }
  const exporterWarnings: string[] = [];
  const data = withSecuritySchemes(exportToOpenAPI(collection, exporterWarnings), found);
  return { data, warnings: [...warnings, ...exporterWarnings] };
}
