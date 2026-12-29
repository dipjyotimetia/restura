import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isConfiguredAuth, resolveEffectiveAuth } from '@shared/auth/inheritance';
import { flattenCollection } from '@shared/collection-run/flatten';
import { httpFileBlock, isHttpFile } from '@shared/collections/http-file';
import { getPostmanSidecar } from '@shared/collections/postman';
import { isGraphQLSubscriptionRequest, SUBSCRIPTION_SKIP_REASON } from '@shared/graphql/wire';
import { COLLECTION_VARIABLES_ENTRY } from '@shared/opencollection/environment-names';
import {
  loadCollectionFromDir,
  loadCollectionFromFile,
} from '@shared/opencollection/node/fs-reader';
import type { OpenCollection } from '@shared/opencollection/schemas';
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
import {
  folderSecretVariableNames,
  folderVariableValues,
  splitCollectionVariables,
} from './collectionVariables.js';
import { type LoadedHttpFile, loadHttpFile } from './httpFileCollection.js';
import { loadLegacyFileCollection, warnLegacyOnce } from './legacyCollection.js';
import { type NamedEnvironments, namedEnvironments } from './namedEnvironments.js';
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
  /** `.http` files: where the request is, counted from 1. */
  line?: number;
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
  | 'opencollection-file'
  | 'opencollection-dir'
  | 'legacy-dir'
  | 'postman-v2'
  | 'postman-v3'
  | 'http-file';

export interface LoadCollectionOptions {
  /** Override the shared Postman v3 caps (tests; defaults: `POSTMAN_V3_LIMITS`). */
  postmanLimits?: PostmanLimits;
  /** The caller runs `.http` files with `HttpFileRun`; others must not send them half resolved. */
  httpFiles?: boolean;
  /** `--env-name`: the environment of an OpenCollection file to use (`namedEnvironments.ts`). */
  envName?: string;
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
  /** `.http` files only. */
  httpFile?: LoadedHttpFile;
  /** With `envName` only: the environments to choose from, and the chosen one if it is there. */
  named?: NamedEnvironments;
}

/**
 * Load a Restura collection from disk. Auto-detects the on-disk format:
 *
 * 1. **OpenCollection bundled** — single `.yaml`/`.yml` file with a top-level
 *    `opencollection: "1.0.0"` key. Loaded via `loadCollectionFromFile`.
 * 2. **OpenCollection directory** — directory containing `opencollection.yml`
 *    (or `.yaml`) and per-request `*.yaml` files / folder subdirectories.
 *    Loaded via `loadCollectionFromDir`.
 * 3. **`.http` / `.rest` file** — run as it is (`httpFileRun.ts`).
 * 4. **Legacy file-collection** — directory containing `_collection.yaml`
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
    if (isHttpFile(target)) return loadHttpFileCollection(target, options);
    // Postman (.zip / .json / Postman-v3 YAML) first; other YAML is OpenCollection.
    const postman = await loadPostmanFile(target, limits);
    if (postman) return fromPostman(postman.collection, postman.report);
    return fromOpenCollection(await loadCollectionFromFile(target), 'opencollection-file', options);
  }

  if (!info.isDirectory()) {
    throw new Error(`Collection target is neither a file nor a directory: ${target}`);
  }

  const ocRoot = await findExisting(target, ['opencollection.yml', 'opencollection.yaml']);
  if (ocRoot) {
    return fromOpenCollection(await loadCollectionFromDir(target), 'opencollection-dir', options);
  }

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

async function loadHttpFileCollection(
  target: string,
  options: LoadCollectionOptions
): Promise<LoadedCollection> {
  if (!options.httpFiles) {
    throw new Error(`${target}: a .http file only runs directly, with \`restura run\``);
  }
  const { collection, httpFile } = await loadHttpFile(target);
  const plans = new Map(httpFile.plans.map((plan) => [plan.id, plan]));
  const { requests, skipped } = flattenInternal(collection);
  return {
    meta: extractMeta(collection),
    requests: requests.map((item) => {
      const plan = plans.get(item.request.id);
      if (!plan) return item;
      const blocked = httpFileBlock(plan);
      return {
        ...item,
        filePath: target,
        line: plan.lines.request,
        ...(blocked === undefined ? {} : { blocked }),
      };
    }),
    skipped,
    format: 'http-file',
    httpFile,
  };
}

// ---------------------------------------------------------------------------
// OpenCollection paths
// ---------------------------------------------------------------------------

function fromOpenCollection(
  oc: OpenCollection,
  format: 'opencollection-file' | 'opencollection-dir',
  { envName }: LoadCollectionOptions
): LoadedCollection {
  const internal = ocToInternal(oc);
  const named = envName === undefined ? undefined : namedEnvironments(oc, envName);
  // Once one is chosen, a first entry with another name than `default` is an
  // environment too, and no longer the collection's variables.
  if (named?.chosen) internal.variables = named.collectionVariables;
  const meta = extractMeta(internal, named?.chosen?.names);
  const secretNames = [...(meta.secretVariableNames ?? []), ...(named?.chosen?.secretNames ?? [])];
  return {
    meta: { ...meta, ...(secretNames.length > 0 ? { secretVariableNames: secretNames } : {}) },
    ...flattenInternal(internal),
    format,
    ...(named ? { named } : {}),
  };
}

/** `chosen`: the environments in use, whose private variables count next to the collection's own. */
function extractMeta(c: Collection, chosen: readonly string[] = []): LoadedCollection['meta'] {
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
      const { environment, names } = (entry ?? {}) as { environment?: unknown; names?: unknown };
      const applies =
        typeof environment !== 'string' ||
        environment === COLLECTION_VARIABLES_ENTRY ||
        chosen.includes(environment);
      return applies && Array.isArray(names)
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
      if (!isSubscription && ['http', 'grpc', 'sse', 'mcp'].includes(String(t))) return 'run';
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
