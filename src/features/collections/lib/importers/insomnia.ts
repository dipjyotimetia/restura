import { isConfiguredAuth } from '@shared/auth/inheritance';
import { parseJsonLossless } from '@shared/graphql/lossless-json';
import { v4 as uuidv4 } from 'uuid';
import { migrateScriptPmToRs } from '@/features/scripts/lib/scriptMigrations';
import { assertBoundedDocument } from '@/lib/opencollection';
import { LosslessNumber } from '@/lib/shared/losslessJson';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  CollectionRequest,
  Environment,
  FormDataItem,
  HttpRequest,
  InsomniaBodyParam,
  InsomniaCollection,
  InsomniaV5Document,
  InsomniaV5Item,
  KeyValue,
} from '@/types';
import { foreignScriptWarnings } from './foreignScripts';
import { guardLostAuth, type LostAuth } from './hoppscotch';
import { applyFolderHeaders } from './inheritedHeaders';
import { convertInsomniaAuth } from './insomniaAuth';
import {
  convertInsomniaGrpc,
  convertInsomniaWebSocket,
  type InsomniaProtoFile,
  type InsomniaStreamKind,
  insomniaV4Kind,
  insomniaV4Requests,
  insomniaV4StreamParts,
  insomniaV5Kind,
} from './insomniaStreaming';
import {
  translateInsomniaTemplate,
  translateQuietly,
  translateTemplated,
} from './insomniaTemplate';
import { tidyInsomniaNodes, tidyInsomniaV5 } from './insomniaTidy';
import { importInsomniaV4Environments } from './insomniaV4Environments';
import { mergeProtocolDowngrades, protocolDowngrade } from './protocolDowngrades';
import { coerceHttpMethod, type ImportResult, type ImportWarning } from './types';

/**
 * Import an Insomnia export and convert to Restura's internal Collection +
 * Environment shapes. Supports BOTH export formats through one entry point:
 *
 *  - **v4** — flat `resources[]` linked by `parentId`; `_type` discriminates
 *    workspace / request_group (folder) / request / environment.
 *  - **v5** (Insomnia 2024+) — nested `collection[]` where a node with
 *    `children` is a folder; environments live under a top-level
 *    `environments` object (`data` + `subEnvironments[]`).
 *
 * Request-level fields (auth/body/headers/params/scripts) are shared between
 * the two versions, so the conversion helpers are version-agnostic.
 */
export function importInsomniaCollection(data: unknown): ImportResult {
  // Guard depth/size before traversing — v5 collections are recursive, and a
  // maliciously deep export would otherwise overflow the stack (see
  // `assertBoundedDocument` in `@/lib/opencollection`).
  assertBoundedDocument(data);

  const warnings: ImportWarning[] = [];
  switch (getInsomniaVersion(data)) {
    case 4:
      return importInsomniaV4(data as InsomniaCollection, warnings);
    case 5:
      return importInsomniaV5(
        tidyInsomniaV5(data as Record<string, unknown>) as unknown as InsomniaV5Document,
        warnings
      );
    default:
      throw new Error(
        'Unrecognized Insomnia export — expected v4 (__export_format) or v5 (collection.insomnia.rest/5.0)'
      );
  }
}

/** Detect the Insomnia export format. */
export function getInsomniaVersion(data: unknown): 4 | 5 | null {
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  if (obj._type === 'export' && typeof obj.__export_format === 'number') return 4;
  if (typeof obj.type === 'string' && /^collection\.insomnia\.rest\/5/.test(obj.type)) return 5;
  return null;
}

// ---------------------------------------------------------------------------
// v4 — flat resources[] + parentId
// ---------------------------------------------------------------------------

function importInsomniaV4(
  insomniaData: InsomniaCollection,
  warnings: ImportWarning[]
): ImportResult {
  if (!Array.isArray(insomniaData.resources)) {
    throw new Error('Invalid Insomnia v4 export: missing "resources" array');
  }

  const nodes = tidyInsomniaNodes(insomniaData.resources);
  const resources = nodes as unknown as InsomniaCollection['resources'];
  const workspaces = resources.filter((r) => r._type === 'workspace');
  const requests = insomniaV4Requests(resources); // + gRPC / WS / Socket.IO (#909)
  const streamParts = insomniaV4StreamParts(nodes);
  const folders = resources.filter((r) => r._type === 'request_group');
  const environments = resources.filter((r) => r._type === 'environment');

  const workspace = workspaces[0];
  if (workspaces.length > 1) {
    warnings.push({
      kind: 'unmodelled-construct',
      construct: 'insomnia-workspaces',
      requestName: workspace?.name || 'Imported Collection',
      detail: `The file holds ${workspaces.length} collections (${workspaces
        .map((w) => w.name || 'unnamed')
        .join(', ')}); all their requests were imported into this one`,
    });
  }

  // Identify the base environment: parentId matches the workspace, or absent.
  // Everything else (sub-environments, per-folder envs, etc.) becomes standalone.
  const baseEnv = environments.find(
    (env) => !env.parentId || (workspace && env.parentId === workspace._id)
  );

  const collection: Collection = {
    id: uuidv4(),
    name: workspace?.name || 'Imported Collection',
    items: [],
  };

  // Preserve Insomnia's environment tree instead of flattening the base into
  // collection variables (see insomniaV4Environments for the id rules).
  const importedEnvironments = importInsomniaV4Environments(
    environments,
    baseEnv,
    collection.id,
    objectToKeyValues
  );

  // Keyed by Insomnia `_id` for parent linking only; item ids are fresh UUIDs
  // so importing the same export twice never yields colliding item ids.
  const folderMap = new Map<string, CollectionItem>();
  const folderParent = new Map<string, string | undefined>();
  const folderHeaders = new Map<CollectionItem, KeyValue[]>();
  folders.forEach((folder) => {
    const item: CollectionItem = {
      id: uuidv4(),
      name: folder.name || 'Unnamed Folder',
      type: 'folder',
      items: [],
      ...convertFolderDefaults(folder, warnings),
    };
    folderMap.set(folder._id, item);
    folderHeaders.set(item, convertFolderHeaders(folder));
    folderParent.set(folder._id, folder.parentId);
  });

  // A folder whose parent chain leads back to itself (self-parent or cycle)
  // would never be reachable from the root; attach it to the root instead.
  const parentChainLoops = (folderId: string): boolean => {
    const seen = new Set<string>([folderId]);
    let current = folderParent.get(folderId);
    while (current !== undefined && folderMap.has(current)) {
      if (seen.has(current)) return current === folderId;
      seen.add(current);
      current = folderParent.get(current);
    }
    return false;
  };

  const requestItems: CollectionItem[] = [];
  const requestLost: Array<LostAuth | undefined> = [];
  requests.forEach((req) => {
    const { request, lost } = convertNode(
      { ...req },
      insomniaV4Kind(req._type),
      streamParts.protoFiles,
      streamParts.payloads.get(req._id),
      warnings
    );
    requestLost.push(lost);
    const item: CollectionItem = {
      id: uuidv4(),
      name: req.name || 'Unnamed Request',
      type: 'request',
      request,
    };
    requestItems.push(item);

    if (req.parentId && folderMap.has(req.parentId)) {
      folderMap.get(req.parentId)!.items!.push(item);
    } else {
      collection.items.push(item);
    }
  });

  folders.forEach((folder) => {
    const item = folderMap.get(folder._id);
    if (!item) return;
    if (folder.parentId && folderMap.has(folder.parentId) && !parentChainLoops(folder._id)) {
      folderMap.get(folder.parentId)!.items!.push(item);
    } else {
      collection.items.push(item);
    }
  });

  // The flat export lists resources in no useful order; `metaSortKey` is the
  // order the sidebar shows, folders and requests together.
  const sortKeys = new Map<CollectionItem, number | undefined>();
  folders.forEach((folder) => {
    const item = folderMap.get(folder._id);
    if (item) sortKeys.set(item, folder.metaSortKey);
  });
  requests.forEach((req, index) => {
    const item = requestItems[index];
    if (item) sortKeys.set(item, req.metaSortKey);
  });
  const inOrder = (items: CollectionItem[]) => sortBySortKey(items, (item) => sortKeys.get(item));
  collection.items = inOrder(collection.items);
  for (const item of folderMap.values()) item.items = inOrder(item.items ?? []);

  // Restura's `none` inherits, so an Insomnia "No Auth" / disabled / unsupported
  // auth below a folder with auth would send that folder's credential. Mark
  // such nodes: "No Auth" is sent without it, an unsupported type is refused.
  const nearestAuthedAncestor = (parentId: string | undefined): string | undefined => {
    const seen = new Set<string>();
    let current = parentId;
    while (current !== undefined && folderMap.has(current) && !seen.has(current)) {
      seen.add(current);
      const folder = folderMap.get(current)!;
      if (isConfiguredAuth(folder.auth)) return folder.name;
      current = parentChainLoops(current) ? undefined : folderParent.get(current);
    }
    return undefined;
  };
  folders.forEach((folder) => {
    const item = folderMap.get(folder._id)!;
    const parentId = parentChainLoops(folder._id) ? undefined : folder.parentId;
    guardLostAuth(
      item,
      insomniaLostAuth(folder.authentication, item.auth),
      'Insomnia',
      nearestAuthedAncestor(parentId)
    );
  });
  requests.forEach((req, index) => {
    const item = requestItems[index];
    if (!item) return;
    guardLostAuth(item, requestLost[index], 'Insomnia', nearestAuthedAncestor(req.parentId));
  });
  applyFolderHeaders(collection.items, [], (folder) => folderHeaders.get(folder) ?? []);

  warnings.push(...foreignScriptWarnings('Insomnia', collection));
  return {
    collection,
    environments: importedEnvironments.length > 0 ? importedEnvironments : undefined,
    warnings: mergeProtocolDowngrades(warnings),
  };
}

// ---------------------------------------------------------------------------
// v5 — nested collection[] + children; environments{data, subEnvironments}
// ---------------------------------------------------------------------------

/** Ascending by sort key when every sibling has one; otherwise the listed order stands. */
function sortBySortKey<T>(items: T[], keyOf: (item: T) => unknown): T[] {
  if (!items.every((item) => typeof keyOf(item) === 'number')) return items;
  return items.toSorted((a, b) => Number(keyOf(a)) - Number(keyOf(b)));
}

function importInsomniaV5(doc: InsomniaV5Document, warnings: ImportWarning[]): ImportResult {
  const folderHeaders = new Map<CollectionItem, KeyValue[]>();
  const items = inV5Order(doc.collection ?? []).map((node) =>
    mapV5Item(node, warnings, undefined, folderHeaders)
  );
  applyFolderHeaders(items, [], (folder) => folderHeaders.get(folder) ?? []);

  const collection: Collection = {
    id: uuidv4(),
    name: doc.name || 'Imported Collection',
    items,
  };

  const importedEnvironments: Environment[] = [];
  const env = doc.environments;
  if (env) {
    const baseId = uuidv4();
    importedEnvironments.push({
      id: baseId,
      name: env.name || 'Base environment',
      collectionId: collection.id,
      variables: env.data && typeof env.data === 'object' ? objectToKeyValues(env.data) : [],
    });
    for (const sub of env.subEnvironments ?? []) {
      importedEnvironments.push({
        id: uuidv4(),
        name: sub.name || 'Imported Environment',
        collectionId: collection.id,
        parentId: baseId,
        variables: sub.data && typeof sub.data === 'object' ? objectToKeyValues(sub.data) : [],
      });
    }
  }

  warnings.push(...foreignScriptWarnings('Insomnia', collection));
  return {
    collection,
    environments: importedEnvironments.length > 0 ? importedEnvironments : undefined,
    warnings: mergeProtocolDowngrades(warnings),
  };
}

function inV5Order(nodes: InsomniaV5Item[]): InsomniaV5Item[] {
  return sortBySortKey(nodes, (node) => node.meta?.sortKey);
}

function mapV5Item(
  node: InsomniaV5Item,
  warnings: ImportWarning[],
  /** Nearest ancestor folder with a configured auth (see the v4 guard pass). */
  authSource: string | undefined,
  /** Filled with each folder's own headers. */
  folderHeaders: Map<CollectionItem, KeyValue[]>
): CollectionItem {
  // A node with a `children` array is a folder; anything else is a request.
  if (Array.isArray(node.children)) {
    const name = node.name || 'Unnamed Folder';
    const defaults = convertFolderDefaults(node, warnings);
    const childSource = isConfiguredAuth(defaults.auth) ? name : authSource;
    const folder: CollectionItem = {
      id: uuidv4(),
      name,
      type: 'folder',
      items: inV5Order(node.children).map((child) =>
        mapV5Item(child, warnings, childSource, folderHeaders)
      ),
      ...defaults,
    };
    folderHeaders.set(folder, convertFolderHeaders(node));
    const lost = insomniaLostAuth(node.authentication, folder.auth);
    return guardLostAuth(folder, lost, 'Insomnia', authSource);
  }
  const raw: RawNode = { ...node };
  const kind = insomniaV5Kind(raw);
  const { request, lost } = convertNode(raw, kind, undefined, raw.body, warnings);
  const item: CollectionItem = {
    id: uuidv4(),
    name: node.name || 'Unnamed Request',
    type: 'request',
    request,
  };
  return guardLostAuth(item, lost, 'Insomnia', authSource);
}

type RawNode = InsomniaRequestLike & Record<string, unknown>;

/**
 * Any Insomnia request node → a Restura request, and why its auth was lost.
 * gRPC and WebSocket map natively (#909); Insomnia gRPC requests send no
 * auth, so one below an authenticated folder is marked as "No Auth".
 */
function convertNode(
  node: RawNode,
  kind: InsomniaStreamKind | undefined,
  protoFiles: ReadonlyMap<string, InsomniaProtoFile> | undefined,
  payload: unknown,
  warnings: ImportWarning[]
): { request: CollectionRequest; lost: LostAuth | undefined } {
  if (kind === 'grpc') {
    return {
      request: convertInsomniaGrpc(node, protoFiles, warnings),
      lost: { kind: 'explicit-none' },
    };
  }
  if (kind === 'socketio') {
    warnings.push(protocolDowngrade('Insomnia', kind, node.name || 'Unnamed Request'));
  }
  const request =
    kind === 'websocket'
      ? convertInsomniaWebSocket(node, payload, warnings)
      : convertRequest(node, warnings);
  return { request, lost: insomniaLostAuth(node.authentication, request.auth) };
}

/**
 * Why an Insomnia auth that converted to `none` is lossy: an explicit "No
 * Auth" or a disabled scheme, or an unsupported type. An absent / empty
 * `authentication` is Insomnia's "Inherit from parent", exactly Restura's
 * semantics.
 */
function insomniaLostAuth(
  raw: InsomniaRequestLike['authentication'],
  converted: AuthConfig | undefined
): LostAuth | undefined {
  if (!raw?.type || isConfiguredAuth(converted)) return undefined;
  if (raw.type === 'none' || raw.disabled === true) return { kind: 'explicit-none' };
  return { kind: 'unsupported', type: raw.type };
}

// ---------------------------------------------------------------------------
// Shared request conversion (v4 InsomniaResource and v5 InsomniaV5Item are
// structurally compatible at the request level).
// ---------------------------------------------------------------------------

/** The request-level fields shared by v4 (`InsomniaResource`) and v5 items. */
interface InsomniaRequestLike {
  name?: string;
  method?: string;
  url?: string;
  headers?: Array<{ name: string; value: string; disabled?: boolean }>;
  parameters?: Array<{ name: string; value: string; disabled?: boolean }>;
  pathParameters?: Array<{ name: string; value: string }>;
  environment?: Record<string, unknown>;
  body?: { mimeType?: string; fileName?: string; text?: string; params?: InsomniaBodyParam[] };
  authentication?: { type?: string; [key: string]: unknown };
  // v4 scripts
  preRequestScript?: string;
  afterResponseScript?: string;
  // v5 scripts
  scripts?: { preRequest?: string; afterResponse?: string };
  settingFollowRedirects?: unknown;
  settings?: { followRedirects?: unknown };
}

type FolderDefaults = Pick<
  CollectionItem,
  'auth' | 'variables' | 'preRequestScript' | 'testScript'
>;

/**
 * Folder-level defaults (v4 `request_group`, v5 folder node): auth, variables
 * (Insomnia's folder environment) and the pre-request / after-response scripts that run for every descendant request.
 * Only configured auth lands on the folder, so `none` / disabled auth leaves
 * descendants inheriting from further up, as an absent folder auth does.
 */
function convertFolderDefaults(
  source: Pick<
    InsomniaRequestLike,
    | 'name'
    | 'authentication'
    | 'scripts'
    | 'preRequestScript'
    | 'afterResponseScript'
    | 'environment'
  >,
  warnings: ImportWarning[]
): FolderDefaults {
  const name = source.name || 'Unnamed Folder';
  const defaults: FolderDefaults = {};
  const auth = convertInsomniaAuth(translateQuietly(source.authentication), name, warnings);
  if (auth.type !== 'none') defaults.auth = auth;
  const variables = objectToKeyValues(source.environment ?? {});
  if (variables.length > 0) defaults.variables = variables;
  const { preRequest, afterResponse } = insomniaScripts(source);
  if (preRequest) defaults.preRequestScript = preRequest;
  if (afterResponse) defaults.testScript = afterResponse;
  return defaults;
}

const convertFolderHeaders = (source: Pick<InsomniaRequestLike, 'headers'>): KeyValue[] =>
  convertInsomniaRows(translateQuietly(source.headers ?? []));

/** v4 `settingFollowRedirects` / v5 `settings.followRedirects`: `global`, `on` or `off`. */
function followRedirects(source: InsomniaRequestLike): boolean | undefined {
  const value = source.settings?.followRedirects ?? source.settingFollowRedirects;
  return value === 'on' ? true : value === 'off' ? false : undefined;
}

/**
 * Pre-request / after-response scripts migrated from Postman's `pm.*` to the
 * native `rs.*` namespace. v4 stores `preRequestScript`/`afterResponseScript`;
 * v5 uses `scripts.{preRequest,afterResponse}`. Blank scripts are dropped —
 * empty strings would otherwise round-trip into the editor as "empty file".
 */
function insomniaScripts(
  source: Pick<InsomniaRequestLike, 'scripts' | 'preRequestScript' | 'afterResponseScript'>
): { preRequest?: string; afterResponse?: string } {
  const preRequest = source.scripts?.preRequest ?? source.preRequestScript;
  const afterResponse = source.scripts?.afterResponse ?? source.afterResponseScript;
  return {
    ...(preRequest && preRequest.trim() !== ''
      ? { preRequest: migrateScriptPmToRs(preRequest) }
      : {}),
    ...(afterResponse && afterResponse.trim() !== ''
      ? { afterResponse: migrateScriptPmToRs(afterResponse) }
      : {}),
  };
}

/**
 * Insomnia environment data is a JSON object that may nest; Nunjucks reaches a
 * nested value as `_.a.b`, which {@link translateInsomniaTemplate} turns into
 * `{{a.b}}` — so nested objects flatten to dotted keys.
 */
function objectToKeyValues(data: Record<string, unknown>, prefix = ''): KeyValue[] {
  return Object.entries(data).flatMap(([key, value]): KeyValue[] => {
    const path = `${prefix}${key}`;
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof LosslessNumber)
    )
      return objectToKeyValues(value as Record<string, unknown>, `${path}.`);
    return [
      {
        id: uuidv4(),
        key: path,
        value:
          typeof value === 'string'
            ? translateInsomniaTemplate(value)
            : Array.isArray(value)
              ? JSON.stringify(value)
              : String(value ?? ''),
        enabled: true,
      },
    ];
  });
}

function convertRequest(source: InsomniaRequestLike, warnings: ImportWarning[]): HttpRequest {
  const name = source.name || 'Unnamed Request';
  // Scripts are JavaScript, not templates: translate only the request fields.
  const { scripts, preRequestScript, afterResponseScript, ...templated } = source;
  const raw: InsomniaRequestLike = {
    ...translateTemplated(templated, name, warnings),
    ...(scripts ? { scripts } : {}),
    ...(preRequestScript !== undefined ? { preRequestScript } : {}),
    ...(afterResponseScript !== undefined ? { afterResponseScript } : {}),
  };
  const httpRequest: HttpRequest = {
    id: uuidv4(),
    name,
    type: 'http',
    method: coerceHttpMethod(raw.method, name, warnings),
    url: raw.url || '',
    headers: convertInsomniaRows(raw.headers || []),
    params: convertInsomniaRows(raw.parameters || []),
    body: convertInsomniaBody(raw.body, name, warnings),
    auth: convertInsomniaAuth(raw.authentication, name, warnings),
  };

  if (raw.pathParameters?.length) {
    httpRequest.pathVariables = convertInsomniaRows(raw.pathParameters);
  }

  const follows = followRedirects(raw);
  if (follows !== undefined) httpRequest.settings = { followRedirects: follows };

  // Scripts: Insomnia uses Postman's pm.* namespace; normalize to native rs.*.
  const { preRequest, afterResponse } = insomniaScripts(raw);
  if (preRequest) httpRequest.preRequestScript = preRequest;
  if (afterResponse) httpRequest.testScript = afterResponse;

  return httpRequest;
}

function convertInsomniaRows(
  rows: Array<{ name: string; value: string; disabled?: boolean; description?: string }>
): KeyValue[] {
  return rows.map((row) => ({
    id: uuidv4(),
    key: row.name,
    value: row.value,
    enabled: !row.disabled,
    ...(row.description ? { description: row.description } : {}),
  }));
}

function convertInsomniaBodyParam(param: InsomniaBodyParam, multipart: boolean): FormDataItem {
  const base = {
    id: uuidv4(),
    key: param.name,
    enabled: !param.disabled,
    ...(param.description ? { description: param.description } : {}),
  };
  // A file field's bytes don't travel through Insomnia (it references files by
  // path), so `value` — Restura's base64 file bytes — starts empty.
  if (multipart && param.type === 'file') {
    return {
      ...base,
      value: '',
      type: 'file',
      // Insomnia keeps the whole local path; only its last part is the file's name.
      ...(param.fileName ? { fileName: param.fileName.split(/[\\/]/).pop() ?? '' } : {}),
    };
  }
  return { ...base, value: param.value, type: 'text' };
}

function convertInsomniaBody(
  body: InsomniaRequestLike['body'],
  requestName: string,
  warnings: ImportWarning[]
): HttpRequest['body'] {
  // `body: {}` is how Insomnia stores "No Body".
  if (!body || (!body.mimeType && !body.text && !body.params)) return { type: 'none' };

  const mimeTypeMap: Record<string, HttpRequest['body']['type']> = {
    'application/json': 'json',
    'application/xml': 'xml',
    'text/xml': 'xml',
    'text/plain': 'text',
    'application/x-www-form-urlencoded': 'x-www-form-urlencoded',
    'multipart/form-data': 'form-data',
    'application/graphql': 'graphql',
    'application/octet-stream': 'binary',
  };

  // `Object.hasOwn`: a mime type is file input, so `constructor` must miss.
  const mimeType = body.mimeType ?? '';
  const bodyType = (Object.hasOwn(mimeTypeMap, mimeType) && mimeTypeMap[mimeType]) || 'text';

  if ((bodyType === 'form-data' || bodyType === 'x-www-form-urlencoded') && body.params) {
    const multipart = bodyType === 'form-data';
    const formData = body.params.map((param) => convertInsomniaBodyParam(param, multipart));
    for (const { type, name, fileName } of multipart ? body.params : []) {
      if (type === 'file' && fileName) {
        warnings.push({
          kind: 'unresolved-file',
          option: `${requestName}: ${name}`,
          path: fileName,
        });
      }
    }
    return { type: bodyType, formData };
  }

  if (bodyType === 'binary') {
    if (body.fileName)
      warnings.push({ kind: 'unresolved-file', option: requestName, path: body.fileName });
    return { type: 'binary' };
  }
  if (bodyType === 'graphql') return convertInsomniaGraphqlBody(body.text);

  return { type: bodyType, raw: body.text };
}

/**
 * Insomnia stores a GraphQL body as the JSON envelope
 * `{"query": …, "variables": {…}, "operationName": …}` under
 * `application/graphql`; Restura keeps the query and variables apart.
 */
function convertInsomniaGraphqlBody(text: string | undefined): HttpRequest['body'] {
  let envelope: unknown;
  try {
    envelope = parseJsonLossless(text ?? '');
  } catch {
    return { type: 'graphql', raw: text ?? '' };
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope))
    return { type: 'graphql', raw: text ?? '' };
  const { query, variables, operationName } = envelope as Record<string, unknown>;
  return {
    type: 'graphql',
    raw: typeof query === 'string' ? query : '',
    ...(variables !== undefined && variables !== null
      ? {
          graphqlVariables:
            typeof variables === 'string' ? variables : JSON.stringify(variables, null, 2),
        }
      : {}),
    ...(typeof operationName === 'string' && operationName
      ? { graphqlOperationName: operationName }
      : {}),
  };
}
