import {
  exportPostmanV21,
  type PostmanV21Collection,
  type PostmanV21Export,
} from '@shared/collections/postman';
import { redactVariableValue } from '@shared/collections/postman/text-redaction';
import { v4 as uuidv4 } from 'uuid';
import { internalToOC, serializeOpenCollectionYAML } from '@/lib/opencollection';
import { urlEncodedRaw } from '@/lib/shared/urlEncodedBody';
import type {
  Collection,
  CollectionItem,
  Environment,
  HttpRequest,
  InsomniaResource,
} from '@/types';
import { fieldBodyItems } from './fieldBody';
import { convertAuthToInsomnia, insomniaStreamResources } from './insomniaStreamExport';

export {
  type CollectionExportFormat,
  getCollectionExportWarnings,
} from './exportWarnings';
export { exportToOpenAPI } from './openapiExport';

/**
 * Postman v2.1 (single JSON file, Newman) — a thin call to the shared
 * exporter (`shared/collections/postman/export-v2.ts`, #1229). Callers apply
 * the "include secrets" redaction first. Use {@link exportToPostmanV21} for
 * the structured export report.
 */
export function exportToPostman(collection: Collection): PostmanV21Collection {
  return exportPostmanV21(collection).collection;
}

/** Postman v2.1 collection JSON plus the structured export report. */
export function exportToPostmanV21(collection: Collection): PostmanV21Export {
  return exportPostmanV21(collection);
}

/** A request's URL with its enabled params as an encoded query, before any `#fragment`. */
function appendQueryString(url: string, params: HttpRequest['params']): string {
  const enabled = params.filter((p) => p.enabled && p.key);
  if (enabled.length === 0) return url;
  const qs = enabled
    .map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`)
    .join('&');
  const hash = url.indexOf('#');
  const base = hash === -1 ? url : url.slice(0, hash);
  return `${base}${base.includes('?') ? '&' : '?'}${qs}${url.slice(base.length)}`;
}

export function exportToInsomnia(collection: Collection): {
  _type: string;
  __export_format: number;
  __export_date: string;
  __export_source: string;
  resources: InsomniaResource[];
} {
  const resources: InsomniaResource[] = [];

  // Add workspace
  const workspaceId = `wrk_${generateId()}`;
  resources.push({
    _id: workspaceId,
    _type: 'workspace',
    name: collection.name,
    description: collection.description || '',
  });

  function processItem(item: CollectionItem, parentId: string) {
    if (item.type === 'folder') {
      const folderId = `fld_${generateId()}`;
      resources.push({
        _id: folderId,
        _type: 'request_group',
        name: item.name,
        parentId,
      });

      (item.items || []).forEach((child) => processItem(child, folderId));
    } else {
      // gRPC / WebSocket map natively (#909); other protocols become stubs.
      const request = item.request;
      if (request?.type === 'grpc' || request?.type === 'websocket') {
        resources.push(...insomniaStreamResources(request, item.name, parentId, workspaceId));
        return;
      }
      if (request?.type !== 'http') {
        resources.push({
          _id: `req_${generateId()}`,
          _type: 'request',
          name: request
            ? `${item.name} [${request.type.toUpperCase()} — not supported in Insomnia]`
            : item.name,
          method: 'GET',
          url: request && 'url' in request ? request.url : '',
          parentId,
        });
        return;
      }
      const requestId = `req_${generateId()}`;
      const body = convertBodyToInsomnia(request.body);

      resources.push({
        _id: requestId,
        _type: 'request',
        name: item.name,
        method: request.method,
        url: request.url,
        headers: request.headers.map((h) => ({
          name: h.key,
          value: h.value,
          disabled: !h.enabled,
          ...(h.description ? { description: h.description } : {}),
        })),
        parameters: request.params.map((p) => ({
          name: p.key,
          value: p.value,
          disabled: !p.enabled,
          ...(p.description ? { description: p.description } : {}),
        })),
        ...(body ? { body } : {}),
        ...(request.pathVariables?.length
          ? { pathParameters: request.pathVariables.map((v) => ({ name: v.key, value: v.value })) }
          : {}),
        authentication: convertAuthToInsomnia(request.auth),
        parentId,
      });
    }
  }

  collection.items.forEach((item) => processItem(item, workspaceId));

  return {
    _type: 'export',
    __export_format: 4,
    __export_date: new Date().toISOString(),
    __export_source: 'api-client-web',
    resources,
  };
}

/** Insomnia body; `params` carries multipart / urlencoded fields (Insomnia's native shape). */
interface InsomniaBody {
  mimeType: string;
  text: string;
  params?: Array<{
    name: string;
    value: string;
    disabled: boolean;
    type?: 'file';
    fileName?: string;
    description?: string;
  }>;
}

function convertBodyToInsomnia(body: HttpRequest['body']): InsomniaBody | undefined {
  if (body.type === 'none') return undefined;
  if (body.type === 'graphql')
    return { mimeType: 'application/graphql', text: graphqlEnvelope(body) };

  const mimeTypeMap: Record<string, string> = {
    json: 'application/json',
    xml: 'application/xml',
    text: 'text/plain',
    'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
    'form-data': 'multipart/form-data',
  };

  const fields = fieldBodyItems(body);
  return {
    mimeType: mimeTypeMap[body.type] || 'text/plain',
    text: body.raw || '',
    ...(fields
      ? {
          params: fields.map((f) =>
            f.type === 'file'
              ? // The file's bytes (base64 in `value`) are not portable; Insomnia
                // references files by name.
                {
                  name: f.key,
                  value: '',
                  fileName: f.fileName ?? '',
                  type: 'file' as const,
                  disabled: !f.enabled,
                }
              : {
                  name: f.key,
                  value: f.value,
                  disabled: !f.enabled,
                  ...(f.description ? { description: f.description } : {}),
                }
          ),
        }
      : {}),
  };
}

/**
 * Insomnia's GraphQL body: a JSON envelope of query, variables and operation.
 * Variables that are not valid JSON (e.g. mid-edit) travel as their text.
 */
function graphqlEnvelope(body: HttpRequest['body']): string {
  let variables: unknown;
  const text = body.graphqlVariables?.trim();
  if (text) {
    try {
      variables = JSON.parse(text);
    } catch {
      variables = text;
    }
  }
  return JSON.stringify({
    query: body.raw ?? '',
    ...(variables !== undefined ? { variables } : {}),
    ...(body.graphqlOperationName ? { operationName: body.graphqlOperationName } : {}),
  });
}

const generateId = uuidv4;

export function exportToHAR(collection: Collection): object {
  const entries: object[] = [];

  function collectEntries(items: CollectionItem[]) {
    for (const item of items) {
      if (item.type === 'folder') {
        collectEntries(item.items || []);
      } else if (item.request?.type === 'http') {
        const req = item.request;
        const postData = buildHarPostData(req.body);
        const queryString = req.params
          .filter((p) => p.enabled && p.key)
          .map((p) => ({ name: p.key, value: p.value }));
        const headers = req.headers
          .filter((h) => h.enabled && h.key)
          .map((h) => ({ name: h.key, value: h.value }));
        const fullUrl = appendQueryString(req.url, req.params);

        entries.push({
          startedDateTime: '',
          time: 0,
          request: {
            method: req.method,
            url: fullUrl,
            httpVersion: 'HTTP/1.1',
            cookies: [],
            headers,
            queryString,
            postData: postData ?? undefined,
            headersSize: -1,
            bodySize: postData ? (postData.text?.length ?? 0) : 0,
          },
          response: {
            status: 0,
            statusText: '',
            httpVersion: 'HTTP/1.1',
            cookies: [],
            headers: [],
            content: { size: 0, mimeType: 'text/plain' },
            redirectURL: '',
            headersSize: -1,
            bodySize: -1,
          },
          cache: {},
          timings: { send: 0, wait: 0, receive: 0 },
        });
      }
    }
  }

  collectEntries(collection.items);

  return {
    log: {
      version: '1.2',
      creator: { name: 'Restura', version: '1.0' },
      entries,
    },
  };
}

interface HarPostData {
  mimeType: string;
  text?: string;
  params?: Array<{ name: string; value?: string; fileName?: string; contentType?: string }>;
}

function buildHarPostData(body: HttpRequest['body']): HarPostData | null {
  const fields = fieldBodyItems(body)?.filter((f) => f.enabled && f.key);
  if (fields?.length) {
    const params = fields.map((f) =>
      f.type === 'file'
        ? {
            name: f.key,
            fileName: f.fileName ?? '',
            ...(f.contentType ? { contentType: f.contentType } : {}),
          }
        : { name: f.key, value: f.value }
    );
    return body.type === 'x-www-form-urlencoded'
      ? {
          mimeType: 'application/x-www-form-urlencoded',
          params,
          text: urlEncodedRaw(fields.filter((f) => f.type !== 'file')),
        }
      : { mimeType: 'multipart/form-data', params };
  }
  if (body.type === 'none' || !body.raw) return null;

  const mimeTypeMap: Record<string, string> = {
    json: 'application/json',
    xml: 'application/xml',
    text: 'text/plain',
    'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
    'form-data': 'multipart/form-data',
    graphql: 'application/json',
  };

  return {
    mimeType: mimeTypeMap[body.type] ?? 'text/plain',
    text: body.raw,
  };
}

export function downloadJSON(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Export a Restura collection as a bundled OpenCollection v1.0.0 YAML
 * document. Uses the `_oc` passthrough bag from the importer to emit
 * byte-stable YAML when nothing has been edited.
 */
export function exportToOpenCollection(
  collection: Collection,
  environments: Environment[] = []
): string {
  const oc = internalToOC(collection);
  const owned = environments.filter((environment) => environment.collectionId === collection.id);
  if (owned.length > 0 || hasPrivateVariables(collection.variables)) {
    const names = new Map(owned.map((environment) => [environment.id, environment.name]));
    const existing = oc.config?.environments?.[0] ?? { name: 'default' };
    const exported = owned.map((environment) => ({
      name: environment.name,
      ...(environment.parentId && names.get(environment.parentId)
        ? { extends: names.get(environment.parentId) }
        : {}),
      ...(portableVariables(environment.variables).length > 0
        ? { variables: portableVariables(environment.variables) }
        : {}),
    }));
    oc.config = { ...(oc.config ?? {}), environments: [existing, ...exported] };
    const privateVariables = [
      privateVariableEntry('default', collection.variables),
      ...owned.map((environment) => privateVariableEntry(environment.name, environment.variables)),
    ].filter((entry): entry is { environment: string; names: string[] } => entry !== undefined);
    const extensions = { ...oc.extensions };
    if (privateVariables.length > 0) extensions['x-restura-private-variables'] = privateVariables;
    else delete extensions['x-restura-private-variables'];
    if (Object.keys(extensions).length > 0) oc.extensions = extensions;
  }
  return serializeOpenCollectionYAML({ ...oc, bundled: true });
}

function portableVariables(
  variables: Collection['variables']
): Array<{ name: string; value?: string; secret?: true }> {
  return (variables ?? [])
    .filter((variable) => !variable.private)
    .map((variable) =>
      variable.secret || variable.secretRef
        ? { name: variable.key, secret: true as const }
        : { name: variable.key, value: redactVariableValue(variable.key, variable.value) }
    );
}

function hasPrivateVariables(variables: Collection['variables']): boolean {
  return (variables ?? []).some((variable) => variable.private);
}

function privateVariableEntry(environment: string, variables: Collection['variables']) {
  const names = (variables ?? [])
    .filter((variable) => variable.private)
    .map((variable) => variable.key);
  return names.length > 0 ? { environment, names } : undefined;
}

export function downloadText(content: string, filename: string, mimeType = 'text/plain'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
