import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { isConfiguredAuth, resolveEffectiveAuth } from '@shared/auth/inheritance';
import { flattenCollection } from '@shared/collection-run/flatten';
import {
  fileCollectionMetaSchema,
  fileGrpcRequestSchema,
  fileHttpRequestSchema,
  fileMcpRequestSchema,
  fileSseRequestSchema,
  getRequestTypeFromFilename,
} from '@shared/collections/legacy-file-schema';
import { getPostmanSidecar } from '@shared/collections/postman';
import { isGraphQLSubscriptionRequest, SUBSCRIPTION_SKIP_REASON } from '@shared/graphql/wire';
import {
  loadCollectionFromDir,
  loadCollectionFromFile,
} from '@shared/opencollection/node/fs-reader';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { resolveMcpEffectiveAuth } from '@shared/protocol/mcp-auth';
import type {
  AuthConfig,
  Collection,
  ContractSpecSource,
  GrpcRequest,
  HttpRequest,
  McpRequest,
  SseRequest,
  WebSocketRequest,
} from '@shared/types';
import * as yaml from 'js-yaml';
import { v4 as uuidv4 } from 'uuid';
import {
  type CliPostmanImportReport,
  importPostmanFolder,
  loadPostmanFile,
  type PostmanLimits,
} from './postmanImport.js';

/**
 * A saved WebSocket connection as the CLI runs it. Scripts inherited from the
 * collection / folders are baked in like any request, and the auth it inherits
 * is carried here and applied to the handshake like its own (#894).
 */
export type LoadedWebSocketRequest = WebSocketRequest & {
  auth?: AuthConfig;
  preRequestScript?: string;
  testScript?: string;
};

/** Fields every loaded request carries, whatever its protocol. */
export interface LoadedRequestBase {
  /** Absolute path to the source file when loaded from a directory layout. */
  filePath?: string;
  /** A friendly identifier for reporting — folder path + name (or legacy file path). */
  relativePath: string;
  /** Names of the folders this request lives under, top-down. Empty array = root. */
  folderPath: string[];
  /**
   * Set when the request must NOT be sent; the runner reports it as a failed
   * ("not sent") result with this reason instead of executing it. Used for
   * Postman requests whose auth type Restura cannot sign (imported as `none`),
   * so they never go out unauthenticated or with a fallback credential.
   */
  blocked?: string;
  /**
   * Enabled variables of the folders above this request, outer → inner
   * (inner wins). The runner layers them over env + collection vars and under
   * the iteration row, matching the app's collection runner.
   */
  folderVariables?: Record<string, string>;
  /**
   * Private variable names (collection-level) the CLI cannot resolve: a request
   * using one with no `--env` value is refused (see `executors/variable-guard.ts`).
   */
  privateVariableNames?: readonly string[];
  /**
   * Secret, private or handle-backed variables declared value-less on the
   * collection or on a folder above this request: sending the request with no
   * value for one fails it, before any I/O.
   */
  secretVariableNames?: readonly string[];
}

/** The protocol of a loaded request and the request shape it carries, keyed on `type`. */
export type LoadedRequestVariant =
  | { type: 'http'; request: HttpRequest }
  | { type: 'grpc'; request: GrpcRequest }
  | { type: 'sse'; request: SseRequest }
  | { type: 'mcp'; request: McpRequest }
  | { type: 'websocket'; request: LoadedWebSocketRequest };

/**
 * A runnable request, discriminated on `type`: checking `item.type` narrows
 * `item.request` to that protocol's request shape.
 */
export type LoadedRequest = LoadedRequestBase & LoadedRequestVariant;

/** The protocols the CLI runs. */
export type LoadedRequestType = LoadedRequest['type'];

/** The loaded request of one protocol, e.g. `LoadedRequestOf<'http'>`. */
export type LoadedRequestOf<T extends LoadedRequestType> = Extract<LoadedRequest, { type: T }>;

/** The protocols the legacy `_collection.yaml` layout stores as files. */
type LegacyRequestType = Exclude<LoadedRequestType, 'websocket'>;

/**
 * An item the CLI cannot run (Kafka / MQTT / Socket.IO presets, Postman
 * placeholders, unknown kinds). It never executes, so it is not a request
 * result: the runner reports it as a `skippedItems` entry with its reason
 * (`--fail-on-skip` turns any of them into exit 1).
 */
export interface SkippedItem {
  /** Item name, as shown in the collection. */
  name: string;
  /** Slash-joined folder path plus name. */
  path: string;
  /** Item kind: `kafka`, `mqtt`, `socketio`, `placeholder` or the unknown type. */
  type: string;
  reason: string;
  /** Folder path above the item, for `--folder` filtering. */
  folderPath: string[];
}

export type CollectionFormat =
  'opencollection-file' | 'opencollection-dir' | 'legacy-dir' | 'postman-v2' | 'postman-v3';

export interface LoadCollectionOptions {
  /** Override the shared Postman v3 caps (tests; defaults: `POSTMAN_V3_LIMITS`). */
  postmanLimits?: PostmanLimits;
}

export interface LoadedCollection {
  meta: {
    name: string;
    description?: string;
    variables?: Array<{ key: string; value: string; enabled?: boolean }>;
    privateVariableNames?: string[];
    /**
     * Secret collection variables (value-less in the file): a request that is
     * sent with no value for one fails, the rest of the run carries on.
     */
    secretVariableNames?: string[];
    /** OpenAPI spec attached to the collection (`x-restura-contract`); validated against by `restura run`. */
    contractSpec?: ContractSpecSource;
  };
  requests: LoadedRequest[];
  /** Items the CLI cannot run, in tree order (see `SkippedItem`). */
  skipped?: SkippedItem[];
  /** Format detected at load time — used for deprecation warnings and reporters. */
  format: CollectionFormat;
  /** Postman inputs only: the shared import report (what was dropped / approximated). */
  importReport?: CliPostmanImportReport;
}

/**
 * Load a Restura collection from disk. Auto-detects the on-disk format:
 *
 * 1. **OpenCollection bundled** — single `.yaml`/`.yml` file with a top-level
 *    `opencollection: "1.0.0"` key. Loaded via `loadCollectionFromFile`.
 * 2. **OpenCollection directory** — directory containing `opencollection.yml`
 *    (or `.yaml`) and per-request `*.yaml` files / folder subdirectories.
 *    Loaded via `loadCollectionFromDir`.
 * 3. **Legacy file-collection** — directory containing `_collection.yaml`
 *    plus `*.{http,grpc,sse,mcp}.yaml` files. This format is deprecated; a
 *    warning is emitted via stderr the first time it is seen in a run.
 *
 * All formats normalise to the same `LoadedRequest[]` shape so the runner
 * does not need to care which one produced the data.
 */
export async function loadCollection(
  target: string,
  options: LoadCollectionOptions = {}
): Promise<LoadedCollection> {
  return withUnavailableVariableNames(await loadCollectionByFormat(target, options));
}

/**
 * Stamp every request with the variable names the CLI cannot resolve (collection
 * private and secret names, plus the folder-level secret names `flattenInternal`
 * recorded), so the executor preflight refuses an unresolved one from any entry
 * point. The collection arrays are shared, not copied, per request.
 */
function withUnavailableVariableNames(collection: LoadedCollection): LoadedCollection {
  const privateNames = collection.meta.privateVariableNames ?? [];
  const collectionSecrets = collection.meta.secretVariableNames ?? [];
  if (privateNames.length === 0 && collectionSecrets.length === 0) return collection;
  return {
    ...collection,
    requests: collection.requests.map((request) => {
      const secretNames = request.secretVariableNames
        ? [...new Set([...collectionSecrets, ...request.secretVariableNames])]
        : collectionSecrets;
      return {
        ...request,
        ...(privateNames.length > 0 ? { privateVariableNames: privateNames } : {}),
        ...(secretNames.length > 0 ? { secretVariableNames: secretNames } : {}),
      };
    }),
  };
}

async function loadCollectionByFormat(
  target: string,
  options: LoadCollectionOptions
): Promise<LoadedCollection> {
  const info = await stat(target);
  const limits = options.postmanLimits ?? {};

  if (info.isFile()) {
    // Postman (.zip / .json / Postman-v3 YAML) first; other YAML is OpenCollection.
    const postman = await loadPostmanFile(target, limits);
    if (postman) return fromPostman(postman.collection, postman.report);
    return loadOpenCollectionFile(target);
  }

  if (!info.isDirectory()) {
    throw new Error(`Collection target is neither a file nor a directory: ${target}`);
  }

  const ocRoot = await findExisting(target, ['opencollection.yml', 'opencollection.yaml']);
  if (ocRoot) return loadOpenCollectionDir(target);

  const legacyRoot = await findExisting(target, ['_collection.yaml']);
  if (legacyRoot) {
    warnLegacyOnce();
    return loadLegacyFileCollection(target);
  }

  const postman = await importPostmanFolder(target, limits);
  if (postman) return fromPostman(postman.collection, postman.report);

  throw new Error(
    `No recognised collection layout at ${target}. Expected one of:\n` +
      `  - <dir>/opencollection.yml (OpenCollection directory layout)\n` +
      `  - <dir>/_collection.yaml (legacy Restura file-collection, deprecated)\n` +
      `  - a Postman v3 folder (*.request.yaml / .resources/definition.yaml)\n` +
      `  - a single .yaml/.yml file (bundled OpenCollection or Postman v3)\n` +
      `  - a Postman .json (v2.0 / v2.1 / v3) or v3 .zip file`
  );
}

// ---------------------------------------------------------------------------
// Postman paths (#1202) — the shared parser, then the same flattening as OC
// ---------------------------------------------------------------------------

export function fromPostman(
  c: Collection,
  report: CliPostmanImportReport,
  emitSkipNotices = true
): LoadedCollection {
  // Value-less secrets (v3 vault, v2.1 `type: "secret"`) stay secret names, never empty values:
  // a request still missing one when sent is reported not sent (`--env`, `--data` or a script).
  const meta = extractMeta(c);
  return {
    meta,
    ...flattenInternal(c, emitSkipNotices),
    format: report.sourceVersion === '3.0' ? 'postman-v3' : 'postman-v2',
    importReport: report,
  };
}

// ---------------------------------------------------------------------------
// OpenCollection paths
// ---------------------------------------------------------------------------

async function loadOpenCollectionFile(path: string): Promise<LoadedCollection> {
  const oc = await loadCollectionFromFile(path);
  const internal = ocToInternal(oc);
  return {
    meta: extractMeta(internal),
    ...flattenInternal(internal),
    format: 'opencollection-file',
  };
}

async function loadOpenCollectionDir(dir: string): Promise<LoadedCollection> {
  const oc = await loadCollectionFromDir(dir);
  const internal = ocToInternal(oc);
  return {
    meta: extractMeta(internal),
    ...flattenInternal(internal),
    format: 'opencollection-dir',
  };
}

/**
 * Collection variables as the run's values. A secret, private or handle-backed
 * variable carries no usable value in a file (`secret: true` exports
 * value-less), so it is never folded in as an empty string — that would sit
 * above `--env` and go out silently. Its name is returned instead: the runner
 * fails a request that still has no value for it when that request is sent
 * (`--env`, a `--data` row or an earlier script can supply one). It is not a
 * private name, which would refuse the whole run before a script could set it.
 */
function splitCollectionVariables(
  vars: ReadonlyArray<{ key: string; value: string; enabled?: boolean }> | undefined
): { variables: Array<{ key: string; value: string; enabled?: boolean }>; secretNames: string[] } {
  const variables: Array<{ key: string; value: string; enabled?: boolean }> = [];
  const secretNames: string[] = [];
  for (const v of vars ?? []) {
    if (isValueLessVariable(v)) {
      if (v.key) secretNames.push(v.key);
      continue;
    }
    const item: { key: string; value: string; enabled?: boolean } = { key: v.key, value: v.value };
    if (v.enabled !== undefined) item.enabled = v.enabled;
    variables.push(item);
  }
  return { variables, secretNames };
}

function extractMeta(c: Collection): LoadedCollection['meta'] {
  const out: LoadedCollection['meta'] = { name: c.name };
  if (c.description) out.description = c.description;
  if (c.contractSpec) out.contractSpec = c.contractSpec;
  const split = splitCollectionVariables(c.variables);
  if (split.variables.length > 0) out.variables = split.variables;
  if (split.secretNames.length > 0) out.secretVariableNames = split.secretNames;
  const privateVariables = (c as Collection & { _oc?: { extensions?: Record<string, unknown> } })
    ._oc?.extensions?.['x-restura-private-variables'];
  if (Array.isArray(privateVariables)) {
    out.privateVariableNames = privateVariables.flatMap((entry) => {
      const names = (entry as { names?: unknown }).names;
      return Array.isArray(names)
        ? names.filter((name): name is string => typeof name === 'string')
        : [];
    });
  }
  return out;
}

function flattenInternal(
  c: Collection,
  emitSkipNotices = true
): { requests: LoadedRequest[]; skipped: SkippedItem[] } {
  const skipped: SkippedItem[] = [];
  // The app's run flatten (scripts, nearest-ancestor auth, Postman guard, folder variables);
  // each leaf gets its effective auth and scripts baked in, so executors stay tree-agnostic.
  const leaves = flattenCollection(c.items ?? [], {
    rootScripts: { preRequestScript: c.preRequestScript, testScript: c.testScript },
    rootAuth: isConfiguredAuth(c.auth) ? c.auth : undefined,
    root: c,
    sender: 'the CLI',
    guardOwner: 'path',
    skipFolder: (folder, path) => {
      const placeholder = getPostmanSidecar(folder)?.item;
      if (placeholder === undefined || (folder.items ?? []).length > 0) return false;
      // A Postman v3 item kind with no Restura equivalent (LLM, data,
      // MCP stdio …) imports as an empty placeholder folder. WebSocket /
      // Socket.IO import as native items since #1209 (skipped below);
      // only collections saved before that may still hold placeholders.
      if (emitSkipNotices) reportSkippedPlaceholder(path);
      skipped.push({
        name: folder.name,
        path,
        type: 'placeholder',
        reason: PLACEHOLDER_REASON,
        folderPath: path.split('/').slice(0, -1),
      });
      return true;
    },
    leafAction: (item, path) => {
      const t = item.request?.type;
      if (t === 'kafka' || t === 'mqtt' || t === 'websocket' || t === 'socketio') {
        // The app's collection runner skips connection presets. The CLI runs
        // saved WebSocket items; Kafka, MQTT and Socket.IO are reported as skipped.
        if (t !== 'websocket') {
          if (emitSkipNotices) reportSkippedPreset(t, path);
          skipped.push({
            name: item.name,
            path,
            type: t,
            reason: presetSkipReason(t),
            folderPath: path.split('/').slice(0, -1),
          });
          return 'skip';
        }
        return 'run';
      }
      // GraphQL is http with a graphql body here and the presets were handled
      // above, so anything else is genuinely unrunnable.
      const isSubscription = isGraphQLSubscriptionRequest(item.request);
      if (!isSubscription && (t === 'http' || t === 'grpc' || t === 'sse' || t === 'mcp'))
        return 'run';
      const reason = isSubscription
        ? SUBSCRIPTION_SKIP_REASON
        : `unsupported item type "${String(t)}"; the CLI cannot run it.`;
      if (emitSkipNotices) process.stderr.write(`[restura] skipping "${path}": ${reason}\n`);
      skipped.push({
        name: item.name,
        path,
        type: isSubscription ? 'graphql-subscription' : String(t),
        reason,
        folderPath: path.split('/').slice(0, -1),
      });
      return 'skip';
    },
  });

  const requests = leaves.map((leaf): LoadedRequest => {
    const { item } = leaf;
    const req = item.request;
    // `leafAction` let only the runnable kinds through; anything else here is a bug.
    if (
      req === undefined ||
      (req.type !== 'http' &&
        req.type !== 'grpc' &&
        req.type !== 'sse' &&
        req.type !== 'mcp' &&
        req.type !== 'websocket')
    ) {
      throw new Error(`unexpected non-runnable item "${item.name}" after flattening`);
    }
    const ownAuth: AuthConfig = ('auth' in req ? req.auth : undefined) ?? { type: 'none' };
    // The request's own auth/scripts win, with collection/folder defaults
    // filled in behind them. MCP skips an inherited scheme it can't carry
    // (shared policy, #896) — the same rule the app applies at connect time.
    const effective = {
      auth:
        req.type === 'mcp'
          ? (resolveMcpEffectiveAuth(ownAuth, leaf.inheritedAuth).auth ?? ownAuth)
          : resolveEffectiveAuth(ownAuth, leaf.inheritedAuth),
      ...(leaf.preRequestScript !== undefined ? { preRequestScript: leaf.preRequestScript } : {}),
      ...(leaf.testScript !== undefined ? { testScript: leaf.testScript } : {}),
    };
    const variant = withEffective(req, effective);
    // Folder variables, outer → inner (inner wins), as the app's runner
    // layers them (`flattenRunnables` + `buildValueMap({ folders })`).
    const folderVars = Object.assign({}, ...leaf.folderVariables.map(folderVariableValues));
    const folderSecrets = [...new Set(leaf.folderVariables.flatMap(folderSecretVariableNames))];
    return {
      relativePath: [...leaf.folderPath, item.name].join('/') || item.name,
      folderPath: leaf.folderPath,
      ...variant,
      ...(leaf.blocked ? { blocked: leaf.blocked } : {}),
      ...(Object.keys(folderVars).length > 0 ? { folderVariables: folderVars } : {}),
      ...(folderSecrets.length > 0 ? { secretVariableNames: folderSecrets } : {}),
    };
  });
  return { requests, skipped };
}

type EffectiveFields = Pick<HttpRequest, 'auth' | 'preRequestScript' | 'testScript'>;

/** The loaded variant for a runnable request, with its effective auth/scripts laid over it. */
function withEffective(
  req: HttpRequest | GrpcRequest | SseRequest | McpRequest | WebSocketRequest,
  effective: EffectiveFields
): LoadedRequestVariant {
  switch (req.type) {
    case 'http':
      return { type: 'http', request: { ...req, ...effective } };
    case 'grpc':
      return { type: 'grpc', request: { ...req, ...effective } };
    case 'sse':
      return { type: 'sse', request: { ...req, ...effective } };
    case 'mcp':
      return { type: 'mcp', request: { ...req, ...effective } };
    case 'websocket':
      return { type: 'websocket', request: { ...req, ...effective } };
    default:
      return req satisfies never;
  }
}

/**
 * The send rule for form rows is a truthy `enabled`, but the legacy file format
 * carries `formData` through as written (no schema default). A row saved without
 * the flag has always been sent, so it means enabled. OpenCollection parts are
 * normalised at the source (`ocToInternal`), so only the legacy path needs this.
 */
function withEnabledFormRows(body: HttpRequest['body']): HttpRequest['body'] {
  if (!Array.isArray(body?.formData)) return body;
  return {
    ...body,
    formData: body.formData.map((row) =>
      row.enabled === undefined ? { ...row, enabled: true } : row
    ),
  };
}

/**
 * Enabled folder variables as a value map. Secret (value-less Postman vault),
 * private and handle-backed variables are left out: the CLI cannot resolve
 * them, and an empty value must never shadow a provided one.
 */
function folderVariableValues(
  vars: ReadonlyArray<{ key: string; value: string; enabled?: boolean }> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of vars ?? []) {
    if (!v.key || v.enabled === false || isValueLessVariable(v)) continue;
    out[v.key] = v.value;
  }
  return out;
}

/**
 * The enabled folder variables `folderVariableValues` leaves out as value-less:
 * a request sent with no value for one fails (secret semantics), never with a
 * literal `{{name}}`.
 */
function folderSecretVariableNames(
  vars: ReadonlyArray<{ key: string; value: string; enabled?: boolean }> | undefined
): string[] {
  return (vars ?? [])
    .filter((v) => v.key && v.enabled !== false && isValueLessVariable(v))
    .map((v) => v.key);
}

/** Secret (value-less Postman vault), private or handle-backed: no usable value on disk. */
function isValueLessVariable(v: object): boolean {
  const flags = v as { secret?: unknown; private?: unknown; secretRef?: unknown };
  return flags.secret === true || flags.private === true || flags.secretRef !== undefined;
}

const PLACEHOLDER_REASON =
  'this Postman item kind has no Restura equivalent yet (imported as an empty placeholder); it is not run by the CLI.';

function presetSkipReason(type: 'kafka' | 'mqtt' | 'socketio'): string {
  return type === 'socketio'
    ? 'Socket.IO connections open in the Restura app and are not run by the CLI.'
    : 'Kafka and MQTT connection presets open in the Restura desktop app and are not run by the CLI (no broker transport).';
}

function reportSkippedPlaceholder(path: string): void {
  process.stderr.write(`[restura] skipping "${path}": ${PLACEHOLDER_REASON}\n`);
}

const PRESET_LABEL = {
  kafka: 'Kafka',
  mqtt: 'MQTT',
  websocket: 'WebSocket',
  socketio: 'Socket.IO',
} as const;

function reportSkippedPreset(type: keyof typeof PRESET_LABEL, path: string): void {
  const label = PRESET_LABEL[type];
  const where =
    type === 'kafka' || type === 'mqtt'
      ? 'Kafka and MQTT connection presets open in the Restura desktop app'
      : 'WebSocket and Socket.IO connections open in the Restura app';
  process.stderr.write(
    `[restura] skipping ${label} preset "${path}": ${where} and are not run by the CLI.\n`
  );
}

// ---------------------------------------------------------------------------
// Legacy file-collection path (Restura's pre-OpenCollection on-disk layout)
// ---------------------------------------------------------------------------

let legacyWarned = false;
function warnLegacyOnce(): void {
  if (legacyWarned) return;
  legacyWarned = true;
  process.stderr.write(
    '[restura] DEPRECATION: loading the legacy `_collection.yaml` layout. ' +
      'Re-export this collection from the Restura app to get the OpenCollection ' +
      'directory format (`opencollection.yml`). Legacy support will be removed in a future release.\n'
  );
}

async function loadLegacyFileCollection(directoryPath: string): Promise<LoadedCollection> {
  const metaPath = join(directoryPath, '_collection.yaml');
  const metaText = await readFile(metaPath, 'utf-8');
  const metaRaw = yaml.load(metaText) as unknown;
  const meta = fileCollectionMetaSchema.parse(metaRaw);

  const requests: LoadedRequest[] = [];
  const entries = await readdir(directoryPath, { recursive: true, withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const type = getRequestTypeFromFilename(entry.name);
    if (!type) continue;
    // Node >=24 (engines) always sets Dirent.parentPath; the deprecated `path` alias is not needed.
    const parent = entry.parentPath ?? directoryPath;
    const fullPath = join(parent, entry.name);
    const text = await readFile(fullPath, 'utf-8');
    const raw = yaml.load(text) as unknown;
    const variant = parseLegacyRequest(type, raw);
    const rel = relative(directoryPath, fullPath);
    const segments = rel.split(/[/\\]/);
    const folderPath = segments.slice(0, -1);
    requests.push({
      filePath: fullPath,
      relativePath: rel.split(sep).join('/'),
      folderPath,
      ...variant,
    });
  }

  // Stable ordering — readdir order is filesystem-dependent.
  requests.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  // `_collection.yaml` auth is the collection-level auth: a request whose own
  // auth is `none` inherits it, as in the app and the OpenCollection path.
  const metaAuth = meta.auth as AuthConfig | undefined;
  if (isConfiguredAuth(metaAuth)) {
    const collectionAuth = metaAuth;
    for (const r of requests) {
      const own: AuthConfig = r.request.auth ?? { type: 'none' };
      // MCP skips an inherited scheme it can't carry (shared policy, #896).
      r.request.auth =
        r.type === 'mcp'
          ? (resolveMcpEffectiveAuth(own, collectionAuth).auth ?? own)
          : resolveEffectiveAuth(own, collectionAuth);
    }
  }

  const outMeta: LoadedCollection['meta'] = { name: meta.name };
  if (meta.description !== undefined) outMeta.description = meta.description;
  const split = splitCollectionVariables(meta.variables);
  if (split.variables.length > 0) outMeta.variables = split.variables;
  if (split.secretNames.length > 0) outMeta.secretVariableNames = split.secretNames;

  return { meta: outMeta, requests, format: 'legacy-dir' };
}

function parseLegacyRequest(
  type: LegacyRequestType,
  raw: unknown
): Extract<LoadedRequestVariant, { type: LegacyRequestType }> {
  switch (type) {
    case 'http': {
      const parsed = fileHttpRequestSchema.parse(raw);
      const out: HttpRequest = {
        id: uuidv4(),
        name: parsed.name,
        type: 'http',
        method: parsed.method,
        url: parsed.url,
        headers: (parsed.headers ?? []).map((h) => ({
          id: uuidv4(),
          key: h.key,
          value: h.value,
          enabled: h.enabled,
          ...(h.description !== undefined ? { description: h.description } : {}),
        })),
        params: (parsed.params ?? []).map((p) => ({
          id: uuidv4(),
          key: p.key,
          value: p.value,
          enabled: p.enabled,
          ...(p.description !== undefined ? { description: p.description } : {}),
        })),
        body: withEnabledFormRows((parsed.body as HttpRequest['body']) ?? { type: 'none' }),
        auth: (parsed.auth as HttpRequest['auth']) ?? { type: 'none' },
      };
      if (parsed.preRequestScript !== undefined) out.preRequestScript = parsed.preRequestScript;
      if (parsed.testScript !== undefined) out.testScript = parsed.testScript;
      if (parsed.settings) out.settings = parsed.settings;
      return { type: 'http', request: out };
    }
    case 'grpc': {
      const parsed = fileGrpcRequestSchema.parse(raw);
      const out: GrpcRequest = {
        id: uuidv4(),
        name: parsed.name,
        type: 'grpc',
        methodType: parsed.methodType,
        url: parsed.url,
        service: parsed.service,
        method: parsed.method,
        metadata: (parsed.metadata ?? []).map((m) => ({
          id: uuidv4(),
          key: m.key,
          value: m.value,
          enabled: m.enabled,
          ...(m.description !== undefined ? { description: m.description } : {}),
        })),
        message: parsed.message ?? '',
        auth: (parsed.auth as GrpcRequest['auth']) ?? { type: 'none' },
      };
      if (parsed.preRequestScript !== undefined) out.preRequestScript = parsed.preRequestScript;
      if (parsed.testScript !== undefined) out.testScript = parsed.testScript;
      return { type: 'grpc', request: out };
    }
    case 'sse': {
      const parsed = fileSseRequestSchema.parse(raw);
      const out: SseRequest = {
        id: uuidv4(),
        name: parsed.name,
        type: 'sse',
        url: parsed.url,
        headers: (parsed.headers ?? []).map((h) => ({
          id: uuidv4(),
          key: h.key,
          value: h.value,
          enabled: h.enabled,
          ...(h.description !== undefined ? { description: h.description } : {}),
        })),
        params: (parsed.params ?? []).map((p) => ({
          id: uuidv4(),
          key: p.key,
          value: p.value,
          enabled: p.enabled,
          ...(p.description !== undefined ? { description: p.description } : {}),
        })),
        auth: (parsed.auth as SseRequest['auth']) ?? { type: 'none' },
      };
      if (parsed.eventFilter) out.eventFilter = parsed.eventFilter;
      if (parsed.reconnectOnResume !== undefined) out.reconnectOnResume = parsed.reconnectOnResume;
      if (parsed.autoReconnect !== undefined) out.autoReconnect = parsed.autoReconnect;
      if (parsed.preRequestScript !== undefined) out.preRequestScript = parsed.preRequestScript;
      if (parsed.testScript !== undefined) out.testScript = parsed.testScript;
      return { type: 'sse', request: out };
    }
    case 'mcp': {
      const parsed = fileMcpRequestSchema.parse(raw);
      const out: McpRequest = {
        id: uuidv4(),
        name: parsed.name,
        type: 'mcp',
        url: parsed.url,
        transport: parsed.transport,
        headers: (parsed.headers ?? []).map((h) => ({
          id: uuidv4(),
          key: h.key,
          value: h.value,
          enabled: h.enabled,
          ...(h.description !== undefined ? { description: h.description } : {}),
        })),
        auth: (parsed.auth as McpRequest['auth']) ?? { type: 'none' },
      };
      if (parsed.stdio) {
        // Carried for fidelity only; the MCP executor refuses stdio.
        out.stdio = {
          command: parsed.stdio.command,
          args: parsed.stdio.args ?? [],
          ...(parsed.stdio.cwd !== undefined ? { cwd: parsed.stdio.cwd } : {}),
        };
      }
      // Carried for fidelity only; the CLI offers servers no roots.
      if (parsed.roots) out.roots = parsed.roots as McpRequest['roots'] & object;
      if (parsed.defaultMethod) out.defaultMethod = parsed.defaultMethod;
      if (parsed.defaultParams) out.defaultParams = parsed.defaultParams;
      if (parsed.preRequestScript !== undefined) out.preRequestScript = parsed.preRequestScript;
      if (parsed.testScript !== undefined) out.testScript = parsed.testScript;
      return { type: 'mcp', request: out };
    }
  }
}

async function findExisting(dir: string, candidates: string[]): Promise<string | null> {
  for (const c of candidates) {
    const p = join(dir, c);
    try {
      await stat(p);
      return p;
    } catch {
      // not present
    }
  }
  return null;
}
