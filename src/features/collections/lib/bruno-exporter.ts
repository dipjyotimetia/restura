/**
 * Bruno `.bru` exporter — inverse of `importers/bruno.ts`.
 *
 * Strategy: convert a Restura `Collection` to the JSON shape `@usebruno/lang`
 * accepts, then pipe each request through `jsonToBruV2` and each environment
 * through `envJsonToBruV2`. The shape is verified by running `bruToJsonV2` on
 * real `.bru` text (see the importer's comment block for the schema).
 *
 * Result is a `BrunoExport` value that mirrors the importer's `BrunoSource`,
 * so round-trip is `BrunoSource → importBrunoCollection → ... → exportBrunoCollection → BrunoExport`.
 *
 * `@usebruno/lang` is CommonJS and ~400KB — load it lazily so a renderer that
 * never exports to Bruno doesn't pay the bundle cost.
 */

import { redactVariableValue } from '@shared/collections/postman/text-redaction';
import { isSecretHandle, type SecretValue } from '@shared/secrets/secret-ref';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  Environment,
  HttpRequest,
  KeyValue,
  RequestBody,
} from '@/types';
import { loadBrunoLang } from './bruno-lang';
import { brunoResponseVariableLosses, brunoResponseVariables } from './brunoResponseVariables';
import { BrunoProtoFiles, brunoStreamJson } from './brunoStreamExport';
import { streamExportLosses } from './streamExportLosses';

/**
 * Bruno's `.bru` format is text-only — renders handles as `{{handle:<label>}}`
 * placeholders so the export carries a reference without leaking plaintext.
 */
function brunoSecretValue(value: SecretValue | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value.kind === 'inline') return value.value;
  if (value.kind === 'external')
    return `{{external:${value.provider}:${value.profileId}:${value.secretId}${value.selector ? `:${value.selector}` : ''}}}`;
  return `{{handle:${value.label ?? value.id}}}`;
}

/**
 * Warnings surfaced by the exporter when an item couldn't be represented
 * cleanly in Bruno's `.bru` format. Callers (the Sidebar export UI in
 * particular) should display these so the user knows what survived the
 * round-trip and what didn't.
 *
 * gRPC and WebSocket requests export natively (#909); a field Bruno can't
 * hold is a `lossy-field` warning naming the item. Other protocols (SSE,
 * MCP, Socket.IO, brokers) have no `.bru` type and are exported as URL-only
 * stubs that won't run in Bruno. The auth case fires when `strict: false`
 * (default) silently dropped an auth descriptor Bruno doesn't recognise.
 */
export interface BrunoExportWarning {
  kind: 'non-http-request' | 'lossy-field' | 'unsupported-auth' | 'secret-value-omitted';
  /** Bruno-relative path to the affected file (or '' for collection-level). */
  path: string;
  /** Short human-readable explanation. */
  message: string;
  /** The affected request's name (`non-http-request`, `lossy-field`), so summaries can list it (#909). */
  itemName?: string;
  /** The affected request's Restura protocol (`non-http-request`). */
  requestType?: string;
}

/** A Restura collection serialised as Bruno workspace files. */
export type BrunoExport =
  | {
      kind: 'directory';
      entries: Array<{ relativePath: string; content: string }>;
      warnings: BrunoExportWarning[];
    }
  | { kind: 'single'; content: string; warnings: BrunoExportWarning[] };

export interface ExportBrunoOptions {
  /** Optional environments to include under `environments/<name>.bru`. */
  environments?: Environment[];
  /** Strict mode: throw on unrepresentable items. Default: `false` (warn-only). */
  strict?: boolean;
}

type BrunoVariable = KeyValue & { private?: boolean; secretRef?: SecretValue };

/** Flagged secret, or backed by a `secretRef`: its value is never written. */
function isSecretVariable(variable: BrunoVariable): boolean {
  return variable.secret === true || variable.secretRef !== undefined;
}

function holdsPlaintext(variable: BrunoVariable): boolean {
  if (!isSecretVariable(variable)) {
    return redactVariableValue(variable.key, variable.value) !== variable.value;
  }
  if (variable.value) return true;
  const ref = variable.secretRef;
  if (ref === undefined || isSecretHandle(ref)) return false;
  return typeof ref === 'string' ? ref !== '' : ref.kind === 'inline' && ref.value !== '';
}

/** Private variables stay local; secret values are blank in the file and reported by name. */
function portableBrunoVariables(
  variables: readonly BrunoVariable[] | undefined,
  path: string,
  warnings: BrunoExportWarning[]
): BrunoVariable[] {
  const portable = (variables ?? []).filter((variable) => !variable.private);
  const omitted = portable.filter(holdsPlaintext).map((variable) => variable.key);
  if (omitted.length > 0) {
    warnings.push({
      kind: 'secret-value-omitted',
      path,
      message: `Credentials in ${path} were not exported: ${omitted.join(', ')}. Re-enter them after import.`,
    });
  }
  return portable.map((variable) =>
    isSecretVariable(variable)
      ? { ...variable, value: '' }
      : { ...variable, value: redactVariableValue(variable.key, variable.value) }
  );
}

/**
 * Single-request convenience — exports just one HTTP request as a `.bru` text.
 */
export async function exportBrunoRequest(request: HttpRequest): Promise<string> {
  const lang = await loadBrunoLang();
  const json = httpRequestToBruJson(request, request.name || 'request', 1);
  return lang.jsonToBruV2(json);
}

/** Bruno's `.bru` has HTTP, GraphQL, gRPC and WebSocket requests — flag any other kind. */
function nonHttpWarning(name: string, type: string, path: string): BrunoExportWarning {
  return {
    kind: 'non-http-request',
    path,
    itemName: name,
    requestType: type,
    message: `Request "${name}" is type "${type}", which Bruno has no request type for — exported as a URL-only stub; protocol-specific data (subscription frames, MCP messages, broker settings) was dropped.`,
  };
}

/**
 * Full collection export — produces a directory layout matching Bruno's
 * filesystem layout. Returns a structure the caller can write to disk
 * (Electron) or zip into a download blob (web).
 */
export async function exportBrunoCollection(
  collection: Collection,
  opts: ExportBrunoOptions = {}
): Promise<BrunoExport> {
  const lang = await loadBrunoLang();
  const entries: Array<{ relativePath: string; content: string }> = [];
  const warnings: BrunoExportWarning[] = [];

  // bruno.json — minimal config
  entries.push({
    relativePath: 'bruno.json',
    content: JSON.stringify(
      {
        version: '1',
        name: collection.name,
        type: 'collection',
      },
      null,
      2
    ),
  });

  // collection.bru — top-level defaults
  const collectionBruJson: Record<string, unknown> = {};
  const collectionVariables = portableBrunoVariables(
    collection.variables,
    'collection.bru',
    warnings
  );
  if (collectionVariables.length > 0) {
    collectionBruJson.vars = {
      req: collectionVariables.map((v, i) => ({
        name: v.key,
        value: v.value,
        enabled: v.enabled !== false,
        local: false,
        ...(v.id ? {} : { _idx: i }),
      })),
    };
  }
  if (collection.auth && collection.auth.type !== 'none') {
    const ba = authToBruno(collection.auth, opts.strict ?? false);
    if (ba) {
      collectionBruJson.auth = ba.blocks;
      collectionBruJson.http = { auth: ba.discriminator };
    }
  }
  if (Object.keys(collectionBruJson).length > 0) {
    entries.push({
      relativePath: 'collection.bru',
      content: lang.jsonToCollectionBru(collectionBruJson),
    });
  }

  // Environments under environments/<name>.bru
  const envNames = new Set<string>();
  for (const env of opts.environments ?? []) {
    const safeName = uniqueName(sanitiseFileName(env.name), envNames);
    const relativePath = `environments/${safeName}.bru`;
    const envJson = environmentToBrunoJson(
      portableBrunoVariables(env.variables, relativePath, warnings)
    );
    entries.push({
      relativePath,
      content: lang.envJsonToBruV2(envJson),
    });
  }

  // Walk the item tree, emitting one .bru file per request (+ any `.proto`).
  const protos = new BrunoProtoFiles();
  const streamAuth = (auth: AuthConfig) => authToBruno(auth, false);
  let seq = 1;
  const writeItems = (items: CollectionItem[], folderPath: string) => {
    // Sanitised names can collide ("a/b" vs "a:b", or differ only by case on
    // case-insensitive filesystems) — dedupe per directory so siblings never
    // overwrite each other.
    const usedFolders = new Set<string>();
    const usedFiles = new Set<string>();
    for (const item of items) {
      if (item.type === 'folder') {
        const folderSlug = uniqueName(sanitiseFileName(item.name), usedFolders);
        const nextPath = folderPath ? `${folderPath}/${folderSlug}` : folderSlug;
        writeItems(item.items ?? [], nextPath);
      } else if (item.request) {
        const req = item.request;
        const fileName = uniqueName(sanitiseFileName(item.name), usedFiles);
        const relPath = folderPath ? `${folderPath}/${fileName}.bru` : `${fileName}.bru`;
        // gRPC / WebSocket have native `.bru` types (#909); the fields Bruno
        // can't hold are reported by name.
        if (req.type === 'grpc' || req.type === 'websocket') {
          const json = brunoStreamJson(req, item.name, seq++, streamAuth, protos);
          entries.push({ relativePath: relPath, content: lang.jsonToBruV2(json) });
          for (const loss of streamExportLosses(req, 'bruno')) {
            warnings.push({
              kind: 'lossy-field',
              path: relPath,
              itemName: item.name,
              message: loss,
            });
          }
          continue;
        }
        // SSE / MCP / Socket.IO / brokers have no `.bru` type: emit a URL-only
        // stub AND a warning; in strict mode the warning becomes a thrown error.
        if (req.type !== 'http') {
          const message = nonHttpWarning(item.name, req.type, relPath);
          if (opts.strict) {
            throw new Error(message.message);
          }
          warnings.push(message);
          const stub = nonHttpRequestStub(item.name, req, seq++);
          entries.push({ relativePath: relPath, content: lang.jsonToBruV2(stub) });
          continue;
        }
        warnings.push(...brunoResponseVariableLosses(req, relPath, item.name));
        const json = httpRequestToBruJson(req, item.name, seq++);
        entries.push({ relativePath: relPath, content: lang.jsonToBruV2(json) });
      }
    }
  };

  writeItems(collection.items, '');
  entries.push(...protos.entries);
  return { kind: 'directory', entries, warnings };
}

// ---------------------------------------------------------------------------
// HTTP request → Bruno JSON
// ---------------------------------------------------------------------------

function httpRequestToBruJson(
  request: HttpRequest,
  fallbackName: string,
  seq: number
): Record<string, unknown> {
  const name = request.name || fallbackName;
  const method = (request.method || 'GET').toLowerCase();

  const body = request.body ?? { type: 'none' };
  const { bodyJson, bodyDiscriminator } = bodyToBruno(body);
  const auth = authToBruno(request.auth, false);

  const json: Record<string, unknown> = {
    meta: { name, type: 'http', seq },
    http: {
      method,
      url: request.url,
      ...(bodyDiscriminator ? { body: bodyDiscriminator } : {}),
      ...(auth ? { auth: auth.discriminator } : {}),
    },
    ...(request.params && request.params.length > 0
      ? {
          params: request.params.map((p) => ({
            name: p.key,
            value: p.value,
            enabled: p.enabled !== false,
            type: 'query',
          })),
        }
      : {}),
    ...(request.headers && request.headers.length > 0
      ? {
          headers: request.headers.map((h) => ({
            name: h.key,
            value: h.value,
            enabled: h.enabled !== false,
          })),
        }
      : {}),
    ...(bodyJson !== undefined ? { body: bodyJson } : {}),
    ...(auth ? { auth: auth.blocks } : {}),
    ...brunoResponseVariables(request),
    ...(request.preRequestScript || request.testScript
      ? {
          script: {
            ...(request.preRequestScript ? { req: request.preRequestScript } : {}),
            ...(request.testScript ? { res: request.testScript } : {}),
          },
        }
      : {}),
  };

  return json;
}

function bodyToBruno(body: RequestBody): {
  bodyJson?: Record<string, unknown>;
  bodyDiscriminator?: string;
} {
  switch (body.type) {
    case 'none':
      return {};
    case 'json':
      return { bodyJson: { json: body.raw ?? '' }, bodyDiscriminator: 'json' };
    case 'xml':
      return { bodyJson: { xml: body.raw ?? '' }, bodyDiscriminator: 'xml' };
    case 'text':
      return { bodyJson: { text: body.raw ?? '' }, bodyDiscriminator: 'text' };
    case 'graphql': {
      // Restura's model: `raw` is the query document, `graphqlVariables` the
      // variables JSON. Bruno has no operation-name field, so
      // `graphqlOperationName` has nowhere to go.
      const { query, variables } = graphqlQueryAndVariables(body);
      return {
        bodyJson: { graphql: { query, variables } },
        bodyDiscriminator: 'graphql',
      };
    }
    case 'x-www-form-urlencoded':
      return {
        bodyJson: {
          formUrlEncoded: (body.formData ?? []).map((f) => ({
            name: f.key,
            value: f.value,
            enabled: f.enabled !== false,
          })),
        },
        bodyDiscriminator: 'formUrlEncoded',
      };
    case 'form-data':
      return {
        bodyJson: {
          // A file row's `value` is the picked file's base64 bytes — never
          // export them. Bruno references files by path (`@file(<path>)`, a
          // path array in the JSON form); the file name is all we have.
          multipartForm: (body.formData ?? []).map((f) =>
            f.type === 'file'
              ? {
                  name: f.key,
                  value: f.fileName ? [f.fileName] : [],
                  enabled: f.enabled !== false,
                  type: 'file',
                }
              : { name: f.key, value: f.value, enabled: f.enabled !== false, type: 'text' }
          ),
        },
        bodyDiscriminator: 'multipartForm',
      };
    case 'binary':
      return { bodyJson: { file: [] }, bodyDiscriminator: 'file' };
    default:
      return {};
  }
}

/**
 * Read a graphql body as `{ query, variables }`. Falls back to a legacy
 * `{query, variables}` JSON envelope in `raw` only when it parses as JSON with
 * a string `query` (a bare query document never does).
 */
function graphqlQueryAndVariables(body: RequestBody): { query: string; variables: string } {
  const raw = body.raw ?? '';
  const native = { query: raw, variables: body.graphqlVariables ?? '' };
  if (body.graphqlVariables !== undefined && body.graphqlVariables !== '') return native;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return native;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return native;
  const envelope = parsed as { query?: unknown; variables?: unknown };
  if (typeof envelope.query !== 'string') return native;
  let variables = '';
  if (typeof envelope.variables === 'string') variables = envelope.variables;
  else if (envelope.variables !== undefined && envelope.variables !== null) {
    variables = JSON.stringify(envelope.variables);
  }
  return { query: envelope.query, variables };
}

function authToBruno(
  auth: AuthConfig,
  strict: boolean
): { blocks: Record<string, unknown>; discriminator: string } | null {
  switch (auth.type) {
    case 'none':
      return null;
    case 'basic':
      return {
        blocks: {
          basic: {
            username: auth.basic?.username ?? '',
            password: brunoSecretValue(auth.basic?.password),
          },
        },
        discriminator: 'basic',
      };
    case 'bearer':
      return {
        blocks: { bearer: { token: brunoSecretValue(auth.bearer?.token) } },
        discriminator: 'bearer',
      };
    case 'api-key':
      return {
        blocks: {
          apikey: {
            key: auth.apiKey?.key ?? '',
            value: brunoSecretValue(auth.apiKey?.value),
            placement: auth.apiKey?.in === 'query' ? 'queryparams' : 'header',
          },
        },
        discriminator: 'apikey',
      };
    case 'aws-signature':
      return {
        blocks: {
          awsv4: {
            accessKeyId: auth.awsSignature?.accessKey ?? '',
            secretAccessKey: brunoSecretValue(auth.awsSignature?.secretKey),
            region: auth.awsSignature?.region ?? '',
            service: auth.awsSignature?.service ?? '',
          },
        },
        discriminator: 'awsv4',
      };
    case 'digest':
      return {
        blocks: {
          digest: {
            username: auth.digest?.username ?? '',
            password: brunoSecretValue(auth.digest?.password),
          },
        },
        discriminator: 'digest',
      };
    case 'oauth2': {
      const o = auth.oauth2;
      const accessToken = brunoSecretValue(o?.accessToken);
      const clientSecret = brunoSecretValue(o?.clientSecret);
      return {
        blocks: {
          oauth2: {
            ...(o?.grantType ? { grantType: o.grantType } : {}),
            ...(accessToken ? { accessToken } : {}),
            ...(o?.clientId ? { clientId: o.clientId } : {}),
            ...(clientSecret ? { clientSecret } : {}),
            ...(o?.redirectUri ? { callbackUrl: o.redirectUri } : {}),
            ...(o?.authorizationUrl ? { authorizationUrl: o.authorizationUrl } : {}),
            ...(o?.tokenUrl ? { accessTokenUrl: o.tokenUrl } : {}),
            ...(o?.scope ? { scope: o.scope } : {}),
          },
        },
        discriminator: 'oauth2',
      };
    }
    case 'oauth1': {
      const o = auth.oauth1 ?? { consumerKey: '', consumerSecret: '' };
      const accessToken = brunoSecretValue(o.accessToken);
      const accessTokenSecret = brunoSecretValue(o.accessTokenSecret);
      return {
        blocks: {
          oauth1: {
            consumerKey: o.consumerKey ?? '',
            consumerSecret: brunoSecretValue(o.consumerSecret),
            ...(accessToken ? { accessToken } : {}),
            ...(accessTokenSecret ? { accessTokenSecret } : {}),
            ...(o.signatureMethod ? { signatureMethod: o.signatureMethod } : {}),
            ...(o.realm ? { realm: o.realm } : {}),
          },
        },
        discriminator: 'oauth1',
      };
    }
    case 'ntlm':
      return {
        blocks: {
          ntlm: {
            username: auth.ntlm?.username ?? '',
            password: brunoSecretValue(auth.ntlm?.password),
            ...(auth.ntlm?.domain ? { domain: auth.ntlm.domain } : {}),
            ...(auth.ntlm?.workstation ? { workstation: auth.ntlm.workstation } : {}),
          },
        },
        discriminator: 'ntlm',
      };
    case 'wsse':
      return {
        blocks: {
          wsse: {
            username: auth.wsse?.username ?? '',
            password: brunoSecretValue(auth.wsse?.password),
          },
        },
        discriminator: 'wsse',
      };
    default: {
      if (strict) {
        throw new Error(
          `Bruno export does not support auth type '${(auth as { type: string }).type}'`
        );
      }
      return null;
    }
  }
}

function nonHttpRequestStub(
  name: string,
  req: Collection['items'][number]['request'],
  seq: number
): Record<string, unknown> {
  // Preserve URL for everything that has one — Bruno will at least round-trip
  // the name and URL even if it can't run the request.
  const url =
    req && 'url' in req && typeof (req as { url?: unknown }).url === 'string'
      ? (req as { url: string }).url
      : '';
  const type = req?.type ?? 'http';
  return {
    meta: { name, type, seq },
    http: { method: 'get', url },
  };
}

function environmentToBrunoJson(variables: readonly BrunoVariable[]): Record<string, unknown> {
  return {
    variables: variables.map((v) => ({
      name: v.key,
      value: v.value,
      enabled: v.enabled !== false,
      ...(isSecretVariable(v) ? { secret: true } : {}),
    })),
  };
}

/** Case-insensitively unique name within `used`; appends -2, -3, ... on clash. */
function uniqueName(base: string, used: Set<string>): string {
  let candidate = base;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}-${n++}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function sanitiseFileName(name: string): string {
  // Bruno filenames must not contain `/`, `\`, `:`, `*`, `?`, `"`, `<`, `>`, `|`.
  // Replace each with `_`. Collapse runs of underscores and trim.
  return (
    name
      .replace(/[/\\:*?"<>|]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '') || 'untitled'
  );
}
