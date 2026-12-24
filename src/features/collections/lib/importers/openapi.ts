import { v4 as uuidv4 } from 'uuid';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  FormDataItem,
  HttpMethod,
  HttpRequest,
  KeyValue,
  OpenAPIDocument,
  OpenAPIMediaType,
  OpenAPIOperation,
  OpenAPIParameter,
  OpenAPISchema,
  OpenAPISecurityScheme,
} from '@/types';
import {
  generateExampleFromSchema,
  generateFormDataFromSchema,
  type OpenAPISchema31,
  valueText,
} from './openapiExamples';
import { normalizeOpenApiScalars } from './openapiScalars';
import { dereferenceOpenAPI } from './swaggerParser';
import { coerceHttpMethod, type ImportWarning } from './types';

export { generateExampleFromSchema };

/** Where an unresolvable relative server points until the user sets `baseUrl`. */
const PLACEHOLDER_ORIGIN = 'http://localhost';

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

/** Substitute every `{name}` server variable with its default (or first enum value). */
function applyServerVariables(
  url: string,
  variables: Record<string, { default?: string; enum?: string[] }> | undefined
): string {
  if (typeof url !== 'string') return '';
  return url.replace(/\{([^}]+)\}/g, (match, name: string) => {
    const definition = variables?.[name];
    if (!definition) return match;
    return String(definition.default ?? definition.enum?.[0] ?? '');
  });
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
): string {
  let candidate: string;
  if (isSwagger2) {
    const path = api.basePath || '';
    candidate = api.host ? `${api.schemes?.[0] || 'https'}://${api.host}${path}` : path || '/';
  } else {
    const server = api.servers?.[0];
    candidate = server ? applyServerVariables(server.url, server.variables) : '/';
  }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(candidate)) return candidate.replace(/\/+$/, '');

  let base: URL | undefined;
  try {
    base = sourceUrl ? new URL(candidate, sourceUrl) : undefined;
  } catch {
    base = undefined;
  }
  if (!base) {
    base = new URL(candidate, PLACEHOLDER_ORIGIN);
    warnings?.push({
      kind: 'unmodelled-construct',
      construct: 'openapi-relative-server',
      requestName: api.info.title,
      detail: `The spec has no absolute server URL ("${candidate}"); set the collection variable baseUrl (defaulted to ${PLACEHOLDER_ORIGIN})`,
    });
  }
  return `${base.origin}${base.pathname}`.replace(/\/+$/, '');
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

  // Requests address `{{baseUrl}}` so the server is one edit away (and a
  // relative server never yields an unsendable relative request URL).
  const baseUrlValue = resolveBaseUrl(api, isSwagger2, options.sourceUrl, warnings);
  const baseUrl = '{{baseUrl}}';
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
    variables: [{ id: uuidv4(), key: 'baseUrl', value: baseUrlValue, enabled: true }],
  };

  const collectionVarKeys = new Set<string>(['baseUrl']);
  const reportedSchemes = new Set<string>();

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
        baseUrl,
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
        if (p.in !== 'path' || collectionVarKeys.has(p.name)) continue;
        collectionVarKeys.add(p.name);
        collection.variables?.push({
          id: uuidv4(),
          key: p.name,
          value: paramValue(p),
          enabled: true,
        });
      }

      const item: CollectionItem = {
        id: uuidv4(),
        name: operation.summary || operation.operationId || `${method} ${path}`,
        type: 'request',
        request,
      };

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

  const body = convertOpenAPIBody(operation, parameters, inherited.consumes, schemas);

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
    body.type !== 'none' && body.type !== 'binary' ? contentTypeMap[body.type] : undefined;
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
 * The parameter's sample value: its own example first (it overrides the schema's
 * per the spec), then the schema's, then a default. The first with any text.
 */
function sampleValue(param: OpenAPIParameter): unknown {
  const schema: OpenAPISchema31 = param.schema ?? {};
  return [
    param.example,
    Object.values(param.examples ?? {})[0]?.value,
    schema.example,
    schema.const,
    schema.examples?.[0],
    schema.default,
    param.default,
  ].find((candidate) => valueText(candidate));
}

function paramValue(param: OpenAPIParameter): string {
  return valueText(sampleValue(param));
}

/** Whether an array goes out as one `key=value` per item (the OpenAPI 3 default) or as one list. */
function repeatsPerItem(param: OpenAPIParameter): boolean {
  if (param.collectionFormat !== undefined || !param.schema) {
    return param.collectionFormat === 'multi';
  }
  return (param.style ?? 'form') === 'form' && param.explode !== false;
}

function convertOpenAPIParams(params: OpenAPIParameter[]): KeyValue[] {
  return params.flatMap((param) => {
    const sample = sampleValue(param);
    const values = Array.isArray(sample) && repeatsPerItem(param) ? sample : [sample];
    return values.map((value) => ({
      id: uuidv4(),
      key: param.name,
      value: valueText(value),
      enabled: true,
      description: param.description,
    }));
  });
}

function convertOpenAPIHeaders(params: OpenAPIParameter[]): KeyValue[] {
  return params.map((param) => ({
    id: uuidv4(),
    key: param.name,
    value: paramValue(param),
    enabled: true,
    description: param.description,
  }));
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

/** First media type in `content` whose key satisfies `matches`. */
function findMediaType(
  content: Record<string, OpenAPIMediaType>,
  matches: (mediaType: string) => boolean
): OpenAPIMediaType | undefined {
  for (const [key, mediaType] of Object.entries(content)) {
    if (matches(key)) return mediaType;
  }
  return undefined;
}

function convertOpenAPIBody(
  operation: OpenAPIOperation,
  parameters: OpenAPIParameter[],
  consumes: string[] | undefined,
  schemas?: Record<string, OpenAPISchema>
): HttpRequest['body'] {
  if (operation.requestBody?.content) {
    const content = operation.requestBody.content;
    const byEssence = (...essences: string[]) =>
      findMediaType(content, (key) => essences.includes(essenceOf(key)));

    const jsonMediaType = findMediaType(content, isJsonMediaType);
    if (jsonMediaType) {
      const mediaType = jsonMediaType;
      const example =
        mediaType.example !== undefined
          ? mediaType.example
          : mediaType.examples && Object.values(mediaType.examples)[0]?.value !== undefined
            ? Object.values(mediaType.examples)[0]?.value
            : generateExampleFromSchema(mediaType.schema, schemas);
      return {
        type: 'json',
        raw: example !== undefined ? (JSON.stringify(example, null, 2) ?? '') : '',
      };
    }

    const xmlMediaType = byEssence('application/xml', 'text/xml');
    if (xmlMediaType) {
      return { type: 'xml', raw: xmlMediaType.example?.toString() || '' };
    }

    const multipartMediaType = byEssence('multipart/form-data');
    if (multipartMediaType) {
      return {
        type: 'form-data',
        formData: generateFormDataFromSchema(multipartMediaType.schema, true),
      };
    }

    const urlencodedMediaType = byEssence('application/x-www-form-urlencoded');
    if (urlencodedMediaType) {
      return {
        type: 'x-www-form-urlencoded',
        formData: generateFormDataFromSchema(urlencodedMediaType.schema),
      };
    }

    const textMediaType = byEssence('text/plain');
    if (textMediaType) {
      return { type: 'text', raw: textMediaType.example?.toString() || '' };
    }

    if (byEssence('application/octet-stream')) {
      return { type: 'binary' };
    }
  }

  // Swagger 2.0 body parameter
  const bodyParam = parameters.find((p) => p.in === 'body');
  if (bodyParam?.schema) {
    const example = generateExampleFromSchema(bodyParam.schema, schemas);
    return { type: 'json', raw: JSON.stringify(example, null, 2) ?? '' };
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
            value: valueText(param.default) || valueText(param.example),
            enabled: true,
            description: param.description,
            type: 'text' as const,
          }
    );
    return { type: urlencoded ? 'x-www-form-urlencoded' : 'form-data', formData };
  }

  return { type: 'none' };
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
