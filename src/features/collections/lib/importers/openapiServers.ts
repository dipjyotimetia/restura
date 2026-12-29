/** Where an OpenAPI document's requests go: base URLs as collection variables. */

import { v4 as uuidv4 } from 'uuid';
import type { KeyValue, OpenAPIDocument, OpenAPIServer } from '@/types';
import type { ImportWarning } from './types';

/** Where an unresolvable relative server points until the user sets `baseUrl`. */
const PLACEHOLDER_ORIGIN = 'http://localhost';

/** Substitute every `{name}` server variable with its default (or first enum value). */
function applyServerVariables({ url, variables }: OpenAPIServer): string {
  if (typeof url !== 'string') return '';
  return url.replace(/\{([^}]+)\}/g, (match, name: string) => {
    const definition = variables?.[name];
    if (!definition) return match;
    return String(definition.default ?? definition.enum?.[0] ?? '');
  });
}

const isAbsolute = (url: string) => /^[a-z][a-z\d+.-]*:\/\//i.test(url);
const withoutTrailingSlash = (url: string) => url.replace(/\/+$/, '');

function resolveAgainst(url: string, base: string | undefined): string | undefined {
  if (isAbsolute(url)) return withoutTrailingSlash(url);
  try {
    const resolved = base === undefined ? undefined : new URL(url, base);
    return resolved && withoutTrailingSlash(`${resolved.origin}${resolved.pathname}`);
  } catch {
    return undefined;
  }
}

/**
 * The collection's base URL: the first server (OAS 3) or scheme/host/basePath
 * (Swagger 2), with server variables applied. A relative or missing server is
 * relative to the spec's own location; without one a placeholder origin is
 * used and the user is told to set `baseUrl`.
 */
function resolveBaseUrl(
  api: OpenAPIDocument,
  isSwagger2: boolean,
  sourceUrl: string | undefined,
  warnings: ImportWarning[] | undefined
): { value: string; isPlaceholder: boolean } {
  let candidate: string;
  if (isSwagger2) {
    const path = api.basePath || '';
    candidate = api.host ? `${api.schemes?.[0] || 'https'}://${api.host}${path}` : path || '/';
  } else {
    const server = api.servers?.[0];
    candidate = server ? applyServerVariables(server) : '/';
  }
  const resolved = resolveAgainst(candidate, sourceUrl);
  if (resolved !== undefined) return { value: resolved, isPlaceholder: false };
  warnings?.push({
    kind: 'unmodelled-construct',
    construct: 'openapi-relative-server',
    requestName: api.info.title,
    detail: `The spec has no absolute server URL ("${candidate}"); set the collection variable baseUrl (defaulted to ${PLACEHOLDER_ORIGIN})`,
  });
  const base = new URL(candidate, PLACEHOLDER_ORIGIN);
  const value = withoutTrailingSlash(`${base.origin}${base.pathname}`);
  return { value, isPlaceholder: true };
}

/**
 * Requests address `{{baseUrl}}`, so the server is one edit away. A path or an
 * operation with `servers` of its own gets another variable (`baseUrl2`, …), one
 * per different server.
 */
export class ServerVariables {
  readonly variables: KeyValue[];
  /** The spec does not say where the server is. */
  readonly isPlaceholder: boolean;
  readonly #names: Map<string, string>;
  readonly #relativeTo: string;

  constructor(
    api: OpenAPIDocument,
    isSwagger2: boolean,
    sourceUrl: string | undefined,
    warnings: ImportWarning[] | undefined
  ) {
    const { value, isPlaceholder } = resolveBaseUrl(api, isSwagger2, sourceUrl, warnings);
    this.isPlaceholder = isPlaceholder;
    this.variables = [{ id: uuidv4(), key: 'baseUrl', value, enabled: true }];
    this.#names = new Map([[value, 'baseUrl']]);
    this.#relativeTo = sourceUrl ?? value;
  }

  /** The variable reference for the closest non-empty `servers` list. */
  reference(...lists: Array<OpenAPIServer[] | undefined>): string {
    const server = lists.find((list) => Array.isArray(list) && list.length > 0)?.[0];
    const url = server && resolveAgainst(applyServerVariables(server), this.#relativeTo);
    if (url === undefined) return '{{baseUrl}}';
    let name = this.#names.get(url);
    if (name === undefined) {
      name = `baseUrl${this.#names.size + 1}`;
      this.#names.set(url, name);
      this.variables.push({ id: uuidv4(), key: name, value: url, enabled: true });
    }
    return `{{${name}}}`;
  }
}
