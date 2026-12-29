import { v4 as uuidv4 } from 'uuid';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  FormDataItem,
  HttpMethod,
  HttpRequest,
  ImportedOperation,
  KeyValue,
  OpenAPIDocument,
  OpenAPIMediaType,
  OpenAPIOperation,
  OpenAPIParameter,
  OpenAPISchema,
  OpenAPISecurityScheme,
} from '@/types';
import { importedRequest, withoutIds } from '../openapiUpdate/importedRequest';
import {
  generateExampleFromSchema,
  generateFormDataFromSchema,
  valueText,
} from './openapiExamples';
import {
  convertOpenAPIHeaders,
  convertOpenAPIParams,
  paramValue,
  pathParamValue,
} from './openapiParams';
import { normalizeOpenApiScalars } from './openapiScalars';
import { ServerVariables } from './openapiServers';
import { dereferenceOpenAPI } from './swaggerParser';
import { coerceHttpMethod, type ImportWarning } from './types';

export interface OpenAPIImportOptions {
  /**
   * The URL the spec was fetched from, when imported from a URL. A relative
   * (or absent) server URL resolves against it, as OpenAPI specifies.
   */
  sourceUrl?: string;
}

/** A `parameters` value without the empty entries a hand-edited spec may hold. */
function parameterList(value: unknown): OpenAPIParameter[] {
  return Array.isArray(value) ? value.filter((p) => p && typeof p === 'object') : [];
}

export async function importOpenAPICollection(
  openApiData: unknown,
  warnings?: ImportWarning[],
  options: OpenAPIImportOptions = {}
): Promise<Collection> {
  if (!openApiData || typeof openApiData !== 'object') {
    throw new Error('Invalid OpenAPI document: expected an object');
  }

  const doc = openApiData as Record<string, unknown>;
  if (!doc.openapi && !doc.swagger) {
    throw new Error('Invalid OpenAPI document: missing openapi or swagger version field');
  }
  if (!doc.info || typeof doc.info !== 'object') {
    throw new Error('Invalid OpenAPI document: missing info object');
  }
  if (!doc.paths || typeof doc.paths !== 'object') {
    throw new Error('Invalid OpenAPI document: missing paths object');
  }

  let api: OpenAPIDocument;
  try {
    api = await dereferenceOpenAPI(normalizeOpenApiScalars(doc));
  } catch (error) {
    throw new Error(
      `Failed to parse OpenAPI document: ${error instanceof Error ? error.message : 'Unknown parsing error'}`
    );
  }

  const isSwagger2 = Boolean('swagger' in api && api.swagger);

  const servers = new ServerVariables(api, isSwagger2, options.sourceUrl, warnings);
  if (!isSwagger2 && (api.servers?.length ?? 0) > 1) {
    warnings?.push({
      kind: 'unmodelled-construct',
      construct: 'openapi-additional-servers',
      requestName: api.info.title,
      detail: `Only the first server is used as baseUrl; ignored servers: ${api.servers
        ?.slice(1)
        .map((sv) => sv.url)
        .join(', ')}`,
    });
  }

  const securitySchemes = isSwagger2 ? api.securityDefinitions : api.components?.securitySchemes;
  // Swagger 2 media types: an operation's `consumes` overrides the document's.
  const documentConsumes = isSwagger2 ? api.consumes : undefined;

  const collection: Collection = {
    id: uuidv4(),
    name: api.info.title,
    description: api.info.description,
    items: [],
  };

  const pathVariables = new Map<string, KeyValue>();
  const reportedSchemes = new Set<string>();

  const operations: ImportedOperation[] = [];
  const taggedOperations = new Map<string, CollectionItem[]>();
  const untaggedOperations: CollectionItem[] = [];

  for (const [path, pathItem] of Object.entries(api.paths)) {
    if (!pathItem || typeof pathItem !== 'object') continue; // `/path:` with nothing under it
    const methods: Array<[string, OpenAPIOperation | undefined]> = [
      ['GET', pathItem.get],
      ['POST', pathItem.post],
      ['PUT', pathItem.put],
      ['DELETE', pathItem.delete],
      ['PATCH', pathItem.patch],
      ['OPTIONS', pathItem.options],
      ['HEAD', pathItem.head],
      ['TRACE', pathItem.trace],
    ];

    for (const [method, operation] of methods) {
      if (!operation) continue;

      // Operation-level params override path-level ones with the same (in, name).
      const merged = new Map<string, OpenAPIParameter>();
      for (const p of [pathItem.parameters, operation.parameters].flatMap(parameterList)) {
        merged.set(`${p.in}:${p.name}`, p);
      }
      const allParams = [...merged.values()];
      const opName = operation.summary || operation.operationId || `${method} ${path}`;
      const request = convertOpenAPIOperation(
        path,
        // TRACE (valid OpenAPI, outside Restura's method union) downgrades
        // to GET with a warning rather than failing the import gate.
        coerceHttpMethod(method, opName, warnings),
        operation,
        allParams,
        servers.reference(operation.servers, pathItem.servers),
        {
          // Operation-level `security` overrides the root requirement; an
          // explicit `security: []` opts the operation out of auth.
          security: operation.security ?? api.security,
          consumes: operation.consumes ?? documentConsumes,
          warnings,
          reportedSchemes,
        },
        securitySchemes,
        isSwagger2 ? api.definitions : api.components?.schemas
      );

      for (const p of allParams) {
        if (p.in !== 'path' || pathVariables.has(p.name)) continue;
        const value = pathParamValue(p);
        pathVariables.set(p.name, { id: uuidv4(), key: p.name, value, enabled: true });
      }

      const item: CollectionItem = {
        id: uuidv4(),
        name: operation.summary || operation.operationId || `${method} ${path}`,
        type: 'request',
        request,
      };
      operations.push({
        itemId: item.id,
        method,
        path,
        ...(typeof operation.operationId === 'string' && { operationId: operation.operationId }),
        request: importedRequest(request),
      });

      const tag = operation.tags?.[0];
      if (tag) {
        if (!taggedOperations.has(tag)) taggedOperations.set(tag, []);
        taggedOperations.get(tag)!.push(item);
      } else {
        untaggedOperations.push(item);
      }
    }
  }

  for (const [tagName, items] of taggedOperations) {
    collection.items.push({ id: uuidv4(), name: tagName, type: 'folder', items });
  }
  collection.items.push(...untaggedOperations);
  const serverNames = new Set(servers.variables.map((variable) => variable.key));
  collection.variables = [
    ...servers.variables,
    ...[...pathVariables.values()].filter((variable) => !serverNames.has(variable.key)),
  ];
  collection.openapiImport = {
    title: api.info.title,
    ...(api.info.description && { description: api.info.description }),
    variables: withoutIds(collection.variables),
    ...(servers.isPlaceholder && { placeholderServer: true }),
    operations,
  };

  return collection;
}

function convertOpenAPIOperation(
  path: string,
  method: HttpMethod,
  operation: OpenAPIOperation,
  parameters: OpenAPIParameter[],
  baseUrl: string,
  inherited: {
    security: OpenAPIOperation['security'];
    consumes: string[] | undefined;
    warnings?: ImportWarning[] | undefined;
    reportedSchemes?: Set<string>;
  },
  securitySchemes?: Record<string, OpenAPISecurityScheme>,
  schemas?: Record<string, OpenAPISchema>
): HttpRequest {
  const url = `${baseUrl}${path.replace(/\{([^}]+)\}/g, '{{$1}}')}`;

  const queryParams = parameters.filter((p) => p.in === 'query');
  const headerParams = parameters.filter((p) => p.in === 'header');
  const cookieParams = parameters.filter((p) => p.in === 'cookie');

  const headers = convertOpenAPIHeaders(headerParams);

  if (cookieParams.length > 0) {
    const cookieValue = cookieParams.map((p) => `${p.name}=${paramValue(p)}`).join('; ');
    headers.push({
      id: uuidv4(),
      key: 'Cookie',
      value: cookieValue,
      enabled: true,
      description: 'Cookie parameters',
    });
  }

  const { body, mediaType } = convertOpenAPIBody(
    operation,
    parameters,
    inherited.consumes,
    schemas
  );

  // No multipart entry: a hand-set `multipart/form-data` carries no boundary
  // and would override the one the runtime generates for the built body.
  const contentTypeMap: Record<string, string> = {
    json: 'application/json',
    xml: 'application/xml',
    text: 'text/plain',
    'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
    graphql: 'application/json',
  };
  const contentType =
    mediaType ??
    (body.type !== 'none' && body.type !== 'binary' ? contentTypeMap[body.type] : undefined);
  if (contentType && !headers.some((h) => h.key.toLowerCase() === 'content-type')) {
    headers.push({ id: uuidv4(), key: 'Content-Type', value: contentType, enabled: true });
  }

  const converted = convertOpenAPISecurity(
    inherited.security,
    securitySchemes,
    (construct, detail) => {
      if (!inherited.warnings || inherited.reportedSchemes?.has(construct)) return;
      inherited.reportedSchemes?.add(construct);
      inherited.warnings.push({
        kind: 'unmodelled-construct',
        construct,
        requestName: operation.summary || operation.operationId || `${method} ${path}`,
        detail,
      });
    }
  );
  const auth = converted.auth;
  if (converted.cookie) {
    const existing = headers.find((h) => h.key.toLowerCase() === 'cookie');
    if (existing) existing.value = `${existing.value}; ${converted.cookie}`;
    else
      headers.push({
        id: uuidv4(),
        key: 'Cookie',
        value: converted.cookie,
        enabled: true,
        description: 'API key cookie',
      });
  }

  return {
    id: uuidv4(),
    name: operation.summary || operation.operationId || `${method} ${path}`,
    type: 'http',
    method,
    url,
    headers,
    params: convertOpenAPIParams(queryParams),
    body,
    auth,
  };
}

/**
 * Normalises a media-type key for matching: lower-cased, parameters
 * (`; charset=utf-8`) stripped. `Application/JSON; charset=utf-8` →
 * `application/json`.
 */
function essenceOf(mediaType: string): string {
  return (mediaType.split(';')[0] ?? '').trim().toLowerCase();
}

/** `application/json`, `text/json` and any structured-syntax `+json` suffix. */
function isJsonMediaType(mediaType: string): boolean {
  const essence = essenceOf(mediaType);
  return essence === 'application/json' || essence === 'text/json' || essence.endsWith('+json');
}

// A wildcard: any type will do, so JSON.
const isAnyMediaType = (mediaType: string): boolean =>
  ['*/*', 'application/*'].includes(essenceOf(mediaType));

/** First media type in `content` whose key satisfies `matches`, with that key's essence. */
function findMediaType(
  content: Record<string, OpenAPIMediaType>,
  matches: (mediaType: string) => boolean
): { media: OpenAPIMediaType; essence: string } | undefined {
  for (const [key, media] of Object.entries(content)) {
    if (matches(key)) return { media: media ?? {}, essence: essenceOf(key) };
  }
  return undefined;
}

/** The example a media type states, in `example` or as the first of `examples`. */
function statedMediaExample(media: OpenAPIMediaType): unknown {
  return media.example !== undefined
    ? media.example
    : Object.values(media.examples ?? {})[0]?.value;
}

/** A body, and its media type where that says more than the body type's default. */
interface ConvertedBody {
  body: HttpRequest['body'];
  mediaType?: string | undefined;
}

function convertOpenAPIBody(
  operation: OpenAPIOperation,
  parameters: OpenAPIParameter[],
  consumes: string[] | undefined,
  schemas?: Record<string, OpenAPISchema>
): ConvertedBody {
  const jsonBody = (example: unknown, mediaType?: string): ConvertedBody => ({
    body: {
      type: 'json',
      raw: example !== undefined ? (JSON.stringify(example, null, 2) ?? '') : '',
    },
    mediaType,
  });

  if (operation.requestBody?.content) {
    const content = operation.requestBody.content;
    const byEssence = (...essences: string[]) =>
      findMediaType(content, (key) => essences.includes(essenceOf(key)));

    const json = findMediaType(content, isJsonMediaType);
    if (json) {
      return jsonBody(
        statedMediaExample(json.media) ??
          generateExampleFromSchema(json.media.schema, schemas, { request: true }),
        json.essence
      );
    }

    const xml =
      byEssence('application/xml', 'text/xml') ??
      findMediaType(content, (key) => essenceOf(key).endsWith('+xml'));
    if (xml) {
      return {
        body: { type: 'xml', raw: valueText(statedMediaExample(xml.media)) },
        mediaType: xml.essence,
      };
    }

    const multipart = byEssence('multipart/form-data');
    if (multipart) {
      return {
        body: {
          type: 'form-data',
          formData: generateFormDataFromSchema(multipart.media.schema, true),
        },
      };
    }

    const urlencoded = byEssence('application/x-www-form-urlencoded');
    if (urlencoded) {
      return {
        body: {
          type: 'x-www-form-urlencoded',
          formData: generateFormDataFromSchema(urlencoded.media.schema),
        },
      };
    }

    const text = byEssence('text/plain');
    if (text) {
      return { body: { type: 'text', raw: valueText(statedMediaExample(text.media)) } };
    }

    if (byEssence('application/octet-stream')) return { body: { type: 'binary' } };

    const any = findMediaType(content, isAnyMediaType);
    if (any) {
      return jsonBody(
        statedMediaExample(any.media) ??
          generateExampleFromSchema(any.media.schema, schemas, { request: true })
      );
    }
  }

  // Swagger 2.0 body parameter
  const bodyParam = parameters.find((p) => p.in === 'body');
  if (bodyParam?.schema) {
    return jsonBody(
      generateExampleFromSchema(bodyParam.schema, schemas, { request: true }),
      consumes?.map(essenceOf).find(isJsonMediaType)
    );
  }

  // Swagger 2.0 formData parameters. `consumes` decides the encoding: the
  // spec allows either urlencoded or multipart, and multipart is only the
  // right default when the operation declares it (or declares nothing).
  const formDataParams = parameters.filter((p) => p.in === 'formData');
  if (formDataParams.length > 0) {
    const essences = (consumes ?? []).map(essenceOf);
    const urlencoded =
      essences.includes('application/x-www-form-urlencoded') &&
      !essences.includes('multipart/form-data');
    const formData: FormDataItem[] = formDataParams.map((param) =>
      // Swagger 2 `type: file` is a multipart file part.
      !urlencoded && param.type === 'file'
        ? {
            id: uuidv4(),
            key: param.name,
            value: '',
            enabled: true,
            description: param.description,
            type: 'file' as const,
          }
        : {
            id: uuidv4(),
            key: param.name,
            value: paramValue(param),
            enabled: true,
            description: param.description,
            type: 'text' as const,
          }
    );
    return { body: { type: urlencoded ? 'x-www-form-urlencoded' : 'form-data', formData } };
  }

  return { body: { type: 'none' } };
}

function convertOpenAPISecurity(
  security?: Array<Record<string, string[]>>,
  securitySchemes?: Record<string, OpenAPISecurityScheme>,
  onUnmapped?: (construct: string, detail: string) => void
): { auth: AuthConfig; cookie?: string } {
  const none = { auth: { type: 'none' } as AuthConfig };
  if (!security?.length || !securitySchemes) return none;

  const securityReq = security[0];
  if (!securityReq) return none;

  const schemeName = Object.keys(securityReq)[0];
  if (!schemeName) return none;

  const scheme = securitySchemes[schemeName];
  const scopes = securityReq[schemeName];
  if (!scheme) return none;

  const httpScheme = scheme.scheme?.toLowerCase();
  switch (scheme.type) {
    case 'http':
      if (httpScheme === 'basic')
        return { auth: { type: 'basic', basic: { username: '', password: '' } } };
      if (httpScheme === 'bearer') return { auth: { type: 'bearer', bearer: { token: '' } } };
      if (httpScheme === 'digest')
        return { auth: { type: 'digest', digest: { username: '', password: '' } } };
      onUnmapped?.(
        `openapi-security-http-${httpScheme ?? 'unknown'}`,
        `Security scheme "${schemeName}" uses unsupported HTTP auth scheme "${scheme.scheme ?? ''}"; auth left unset`
      );
      break;
    case 'apiKey':
      if (scheme.in === 'cookie') {
        return { auth: { type: 'none' }, cookie: `${scheme.name || ''}=` };
      }
      return {
        auth: {
          type: 'api-key',
          apiKey: {
            key: scheme.name || '',
            value: '',
            in: scheme.in === 'query' ? 'query' : 'header',
          },
        },
      };
    case 'oauth2':
      return {
        auth: {
          type: 'oauth2',
          oauth2: { accessToken: '', scopes: scopes?.length ? scopes : undefined },
        },
      };
    case 'basic':
      return { auth: { type: 'basic', basic: { username: '', password: '' } } };
    default:
      onUnmapped?.(
        `openapi-security-${String(scheme.type)}`,
        `Security scheme "${schemeName}" of type "${String(scheme.type)}" has no Restura equivalent (e.g. openIdConnect); auth left unset`
      );
  }

  return none;
}
