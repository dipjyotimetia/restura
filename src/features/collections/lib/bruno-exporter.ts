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

import { isConfiguredAuth } from '@shared/auth/inheritance';
import { redactVariableValue } from '@shared/collections/postman/text-redaction';
import { isKnownHttpMethod } from '@shared/protocol/http-method';
import { isSecretHandle, type SecretValue } from '@shared/secrets/secret-ref';
import { buildDisplayUrl } from '@/features/http/lib/urlQuery';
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
import { authToBruno, type BrunoAuthBlock, unsetAuthToBruno } from './brunoAuthExport';
import { brunoResponseVariableLosses, brunoResponseVariables } from './brunoResponseVariables';
import { BrunoProtoFiles, brunoStreamJson } from './brunoStreamExport';
import { streamExportLosses } from './streamExportLosses';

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
  const json = httpRequestToBruJson(
    request,
    request.name || 'request',
    1,
    authToBruno(request.auth, false)
  );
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
  if (collectionVariables.length > 0)
    collectionBruJson.vars = variablesToBruno(collectionVariables);
  Object.assign(collectionBruJson, containerDefaults(collection, opts.strict ?? false));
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
  let seq = 1;
  const writeItems = (items: CollectionItem[], folderPath: string, inherits: boolean) => {
    // Sanitised names can collide ("a/b" vs "a:b", or differ only by case on
    // case-insensitive filesystems) — dedupe per directory so siblings never
    // overwrite each other.
    const usedFolders = new Set<string>();
    // `folder.bru` holds the folder's own settings.
    const usedFiles = new Set<string>(folderPath ? ['folder'] : ['collection', 'folder']);
    let folderSeq = 1;
    for (const item of items) {
      if (item.type === 'folder') {
        const folderSlug = uniqueName(sanitiseFileName(item.name), usedFolders);
        const nextPath = folderPath ? `${folderPath}/${folderSlug}` : folderSlug;
        entries.push({
          relativePath: `${nextPath}/folder.bru`,
          content: lang.jsonToCollectionBru(
            folderToBruJson(
              item,
              folderSeq++,
              inherits,
              portableBrunoVariables(item.variables, `${nextPath}/folder.bru`, warnings),
              opts.strict ?? false
            )
          ),
        });
        writeItems(item.items ?? [], nextPath, inherits || isConfiguredAuth(item.auth));
      } else if (item.request) {
        const req = item.request;
        const exportAuth = (auth: AuthConfig) =>
          authToBruno(auth, false) ?? unsetAuthToBruno(item, inherits);
        const fileName = uniqueName(sanitiseFileName(item.name), usedFiles);
        const relPath = folderPath ? `${folderPath}/${fileName}.bru` : `${fileName}.bru`;
        // gRPC / WebSocket have native `.bru` types (#909); the fields Bruno
        // can't hold are reported by name.
        if (req.type === 'grpc' || req.type === 'websocket') {
          const json = brunoStreamJson(req, item.name, seq++, exportAuth, protos);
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
        const json = httpRequestToBruJson(req, item.name, seq++, exportAuth(req.auth));
        entries.push({ relativePath: relPath, content: lang.jsonToBruV2(json) });
      }
    }
  };

  writeItems(collection.items, '', isConfiguredAuth(collection.auth));
  entries.push(...protos.entries);
  return { kind: 'directory', entries, warnings };
}

// ---------------------------------------------------------------------------
// HTTP request → Bruno JSON
// ---------------------------------------------------------------------------

function httpRequestToBruJson(
  request: HttpRequest,
  fallbackName: string,
  seq: number,
  auth: BrunoAuthBlock | null
): Record<string, unknown> {
  const name = request.name || fallbackName;
  // Bruno writes the usual methods in lower case and sends any other one as spelled.
  const verb = request.method || 'GET';
  const method = isKnownHttpMethod(verb.toUpperCase()) ? verb.toLowerCase() : verb;

  const body = request.body ?? { type: 'none' };
  const { bodyJson, bodyDiscriminator } = bodyToBruno(body);

  const params = [
    ...(request.params ?? []).map((p) => ({ ...rowToBruno(p), type: 'query' })),
    ...(request.pathVariables ?? []).map((p) => ({ ...rowToBruno(p), type: 'path' })),
  ];

  const json: Record<string, unknown> = {
    meta: { name, type: 'http', seq },
    http: {
      method,
      // Bruno sends the URL's own query; its params table only mirrors it.
      url: buildDisplayUrl(request.url, request.params ?? []),
      ...(bodyDiscriminator ? { body: bodyDiscriminator } : {}),
      ...(auth ? { auth: auth.discriminator } : {}),
    },
    ...(params.length > 0 ? { params } : {}),
    ...(request.headers && request.headers.length > 0
      ? {
          headers: request.headers.map(rowToBruno),
        }
      : {}),
    ...(bodyJson !== undefined ? { body: bodyJson } : {}),
    ...(auth ? { auth: auth.blocks } : {}),
    ...brunoResponseVariables(request),
    ...scriptsToBruno(request),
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
          formUrlEncoded: body.formData?.length
            ? body.formData.map(rowToBruno)
            : urlEncodedPairs(body.raw ?? '').map(([name, value]) => ({
                name,
                value,
                enabled: true,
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

function rowToBruno(row: { key: string; value: string; enabled: boolean }) {
  return { name: row.key, value: row.value, enabled: row.enabled !== false };
}

function variablesToBruno(variables: readonly BrunoVariable[]): Record<string, unknown> {
  return { req: variables.map((v) => ({ ...rowToBruno(v), local: false })) };
}

function scriptsToBruno(source: {
  preRequestScript?: string | undefined;
  testScript?: string | undefined;
}): Record<string, unknown> {
  if (!source.preRequestScript && !source.testScript) return {};
  return {
    script: {
      ...(source.preRequestScript ? { req: source.preRequestScript } : {}),
      ...(source.testScript ? { res: source.testScript } : {}),
    },
  };
}

/** The auth and scripts a collection.bru / folder.bru hands its requests. */
function containerDefaults(
  node: Pick<Collection, 'auth' | 'preRequestScript' | 'testScript'>,
  strict: boolean
): Record<string, unknown> {
  const auth = node.auth ? authToBruno(node.auth, strict) : null;
  return {
    // `mode` picks the block; without it Bruno ignores the credentials.
    ...(auth ? { auth: { mode: auth.discriminator, ...auth.blocks } } : {}),
    ...scriptsToBruno(node),
  };
}

function folderToBruJson(
  folder: CollectionItem,
  seq: number,
  inherits: boolean,
  variables: readonly BrunoVariable[],
  strict: boolean
): Record<string, unknown> {
  const unset = unsetAuthToBruno(folder, inherits);
  return {
    meta: { name: folder.name, seq },
    ...(unset ? { auth: { mode: unset.discriminator } } : {}),
    ...containerDefaults(folder, strict),
    ...(variables.length > 0 ? { vars: variablesToBruno(variables) } : {}),
  };
}

/** The pairs of a typed urlencoded body, `{{variables}}` left as they are. */
function urlEncodedPairs(raw: string): Array<[string, string]> {
  return [...new URLSearchParams(raw.trim())];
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
