import { isConfiguredAuth } from '@shared/auth/inheritance';
import { v4 as uuidv4 } from 'uuid';
import { migrateScriptPmToRs } from '@/features/scripts/lib/scriptMigrations';
import { assertBoundedDocument } from '@/lib/opencollection';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  Environment,
  FormDataItem,
  HttpRequest,
  InsomniaBodyParam,
  InsomniaCollection,
  InsomniaV5Document,
  InsomniaV5Item,
  KeyValue,
} from '@/types';
import { guardLostAuth, type LostAuth } from './hoppscotch';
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
      return importInsomniaV5(data as InsomniaV5Document, warnings);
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

  const workspaces = insomniaData.resources.filter((r) => r._type === 'workspace');
  const requests = insomniaData.resources.filter((r) => r._type === 'request');
  const folders = insomniaData.resources.filter((r) => r._type === 'request_group');
  const environments = insomniaData.resources.filter((r) => r._type === 'environment');

  const workspace = workspaces[0];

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
  // collection variables. Original resource IDs are only used while mapping
  // parent links; generated IDs retain Restura's persistence invariant.
  const environmentIds = new Map(environments.map((environment) => [environment._id, uuidv4()]));
  const importedEnvironments: Environment[] = environments.map((environment) => ({
    id: environmentIds.get(environment._id)!,
    name: environment.name || 'Imported Environment',
    collectionId: collection.id,
    ...(environment !== baseEnv && environment.parentId && environmentIds.has(environment.parentId)
      ? { parentId: environmentIds.get(environment.parentId)! }
      : {}),
    variables:
      environment.data && typeof environment.data === 'object'
        ? objectToKeyValues(environment.data)
        : [],
  }));

  // Keyed by Insomnia `_id` for parent linking only; item ids are fresh UUIDs
  // so importing the same export twice never yields colliding item ids.
  const folderMap = new Map<string, CollectionItem>();
  const folderParent = new Map<string, string | undefined>();
  folders.forEach((folder) => {
    const item: CollectionItem = {
      id: uuidv4(),
      name: folder.name || 'Unnamed Folder',
      type: 'folder',
      items: [],
      ...convertFolderDefaults(folder, warnings),
    };
    folderMap.set(folder._id, item);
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
  requests.forEach((req) => {
    const request = convertRequest(req, warnings);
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

  // Restura's `none` inherits, so an Insomnia "No Auth" / disabled / unsupported
  // auth below a folder with auth would send that folder's credential. Mark
  // such nodes so the shared send guard refuses them instead.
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
      item.name,
      nearestAuthedAncestor(parentId),
      warnings
    );
  });
  requests.forEach((req, index) => {
    const item = requestItems[index];
    if (!item) return;
    guardLostAuth(
      item,
      insomniaLostAuth(req.authentication, (item.request as HttpRequest | undefined)?.auth),
      'Insomnia',
      item.name,
      nearestAuthedAncestor(req.parentId),
      warnings
    );
  });

  return {
    collection,
    environments: importedEnvironments.length > 0 ? importedEnvironments : undefined,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// v5 — nested collection[] + children; environments{data, subEnvironments}
// ---------------------------------------------------------------------------

function importInsomniaV5(doc: InsomniaV5Document, warnings: ImportWarning[]): ImportResult {
  const items = (doc.collection ?? []).map((node) => mapV5Item(node, warnings, undefined));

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

  return {
    collection,
    environments: importedEnvironments.length > 0 ? importedEnvironments : undefined,
    warnings,
  };
}

function mapV5Item(
  node: InsomniaV5Item,
  warnings: ImportWarning[],
  /** Nearest ancestor folder with a configured auth (see the v4 guard pass). */
  authSource: string | undefined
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
      items: node.children.map((child) => mapV5Item(child, warnings, childSource)),
      ...defaults,
    };
    const lost = insomniaLostAuth(node.authentication, folder.auth);
    return guardLostAuth(folder, lost, 'Insomnia', name, authSource, warnings);
  }
  const request = convertRequest(node, warnings);
  const item: CollectionItem = {
    id: uuidv4(),
    name: node.name || 'Unnamed Request',
    type: 'request',
    request,
  };
  const lost = insomniaLostAuth(node.authentication, request.auth);
  return guardLostAuth(item, lost, 'Insomnia', item.name, authSource, warnings);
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
  body?: { mimeType?: string; text?: string; params?: InsomniaBodyParam[] };
  authentication?: { type?: string; [key: string]: unknown };
  // v4 scripts
  preRequestScript?: string;
  afterResponseScript?: string;
  // v5 scripts
  scripts?: { preRequest?: string; afterResponse?: string };
}

/**
 * Folder-level defaults (v4 `request_group`, v5 folder node): auth and the
 * pre-request / after-response scripts that run for every descendant request.
 * Only configured auth lands on the folder, so `none` / disabled auth leaves
 * descendants inheriting from further up, as an absent folder auth does.
 */
function convertFolderDefaults(
  source: Pick<
    InsomniaRequestLike,
    'name' | 'authentication' | 'scripts' | 'preRequestScript' | 'afterResponseScript'
  >,
  warnings: ImportWarning[]
): Pick<CollectionItem, 'auth' | 'preRequestScript' | 'testScript'> {
  const name = source.name || 'Unnamed Folder';
  const defaults: Pick<CollectionItem, 'auth' | 'preRequestScript' | 'testScript'> = {};
  const auth = convertInsomniaAuth(
    translateDeep(source.authentication, () => {}),
    name,
    warnings
  );
  if (auth.type !== 'none') defaults.auth = auth;
  const { preRequest, afterResponse } = insomniaScripts(source);
  if (preRequest) defaults.preRequestScript = preRequest;
  if (afterResponse) defaults.testScript = afterResponse;
  return defaults;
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
    if (value && typeof value === 'object' && !Array.isArray(value))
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

// `{{ _.name }}`, `{{_.a.b}}`, `{{ _['name'] }}`, `{{ _["name"] }}`
const INSOMNIA_ENV_VAR =
  /\{\{\s*_(?:\.([A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)*)|\[\s*(['"])([^'"]+)\2\s*\])\s*\}\}/g;

/**
 * Translate Insomnia's Nunjucks environment references to Restura's
 * `{{name}}` syntax. Anything else Nunjucks-only (template tags such as
 * `{% response %}` / `{% uuid %}`, filters, expressions) is kept verbatim.
 */
export function translateInsomniaTemplate(text: string): string {
  return text.replace(
    INSOMNIA_ENV_VAR,
    (_match, dotted: string | undefined, _quote, bracketed: string | undefined) =>
      `{{${dotted ?? bracketed}}}`
  );
}

/** Nunjucks the translation left in place: template tags and `_.`-expressions. */
function hasUntranslatedTemplate(text: string): boolean {
  return /\{%[\s\S]*?%\}|\{\{\s*_[.[]/.test(text);
}

/** Translate every string inside an Insomnia value (strings, arrays, objects). */
function translateDeep<T>(value: T, onString: (text: string) => void): T {
  if (typeof value === 'string') {
    const translated = translateInsomniaTemplate(value);
    onString(translated);
    return translated as T;
  }
  if (Array.isArray(value)) return value.map((entry) => translateDeep(entry, onString)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, translateDeep(entry, onString)])
    ) as T;
  }
  return value;
}

function convertRequest(source: InsomniaRequestLike, warnings: ImportWarning[]): HttpRequest {
  const name = source.name || 'Unnamed Request';
  // Scripts are JavaScript, not templates: translate only the request fields.
  const { scripts, preRequestScript, afterResponseScript, ...templated } = source;
  let untranslated = false;
  const raw: InsomniaRequestLike = {
    ...translateDeep(templated, (text) => {
      untranslated ||= hasUntranslatedTemplate(text);
    }),
    ...(scripts ? { scripts } : {}),
    ...(preRequestScript !== undefined ? { preRequestScript } : {}),
    ...(afterResponseScript !== undefined ? { afterResponseScript } : {}),
  };
  if (untranslated) {
    warnings.push({
      kind: 'unmodelled-construct',
      construct: 'insomnia-template-tag',
      requestName: name,
      detail: 'Insomnia template tags ({% … %}) or Nunjucks expressions were kept verbatim',
    });
  }
  const httpRequest: HttpRequest = {
    id: uuidv4(),
    name,
    type: 'http',
    method: coerceHttpMethod(raw.method, name, warnings),
    url: raw.url || '',
    headers: convertInsomniaHeaders(raw.headers || []),
    params: convertInsomniaParams(raw.parameters || []),
    body: convertInsomniaBody(raw.body),
    auth: convertInsomniaAuth(raw.authentication, name, warnings),
  };

  // Scripts: Insomnia uses Postman's pm.* namespace; normalize to native rs.*.
  const { preRequest, afterResponse } = insomniaScripts(raw);
  if (preRequest) httpRequest.preRequestScript = preRequest;
  if (afterResponse) httpRequest.testScript = afterResponse;

  return httpRequest;
}

function convertInsomniaHeaders(
  headers: Array<{ name: string; value: string; disabled?: boolean }>
): KeyValue[] {
  return headers.map((header) => ({
    id: uuidv4(),
    key: header.name,
    value: header.value,
    enabled: !header.disabled,
  }));
}

function convertInsomniaParams(
  params: Array<{ name: string; value: string; disabled?: boolean }>
): KeyValue[] {
  return params.map((param) => ({
    id: uuidv4(),
    key: param.name,
    value: param.value,
    enabled: !param.disabled,
  }));
}

function convertInsomniaBodyParam(param: InsomniaBodyParam, multipart: boolean): FormDataItem {
  const base = { id: uuidv4(), key: param.name, enabled: !param.disabled };
  // A file field's bytes don't travel through Insomnia (it references files by
  // path), so `value` — Restura's base64 file bytes — starts empty.
  if (multipart && param.type === 'file') {
    return {
      ...base,
      value: '',
      type: 'file',
      ...(param.fileName ? { fileName: param.fileName } : {}),
    };
  }
  return { ...base, value: param.value, type: 'text' };
}

function convertInsomniaBody(body: InsomniaRequestLike['body']): HttpRequest['body'] {
  if (!body) return { type: 'none' };

  const mimeTypeMap: Record<string, HttpRequest['body']['type']> = {
    'application/json': 'json',
    'application/xml': 'xml',
    'text/xml': 'xml',
    'text/plain': 'text',
    'application/x-www-form-urlencoded': 'x-www-form-urlencoded',
    'multipart/form-data': 'form-data',
    'application/graphql': 'graphql',
  };

  const bodyType = (body.mimeType && mimeTypeMap[body.mimeType]) || 'text';

  if ((bodyType === 'form-data' || bodyType === 'x-www-form-urlencoded') && body.params) {
    const multipart = bodyType === 'form-data';
    const formData = body.params.map((param) => convertInsomniaBodyParam(param, multipart));
    return { type: bodyType, formData };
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
    envelope = JSON.parse(text ?? '');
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

/**
 * Pull a string field out of Insomnia's free-form authentication object.
 * Insomnia stores everything as `[key: string]: unknown` so we narrow here.
 */
function getAuthString(auth: Record<string, unknown>, key: string): string | undefined {
  const v = auth[key];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

/**
 * Map an Insomnia OAuth2 `grantType` to our internal enum. Insomnia's
 * `implicit` / `refresh_token` aren't modeled here — return undefined and let
 * the runtime fall back to the default rather than passing an out-of-enum value
 * through, which would fail collectionSchema validation and sink the whole import.
 */
function mapInsomniaGrantType(
  g: string | undefined
): NonNullable<AuthConfig['oauth2']>['grantType'] {
  switch (g) {
    case 'authorization_code':
      return 'authorization_code';
    case 'client_credentials':
      return 'client_credentials';
    case 'password':
      return 'password';
    default:
      return undefined;
  }
}

function convertInsomniaAuth(
  auth:
    | {
        type?: string;
        [key: string]: unknown;
      }
    | undefined,
  requestName: string,
  warnings: ImportWarning[]
): AuthConfig {
  // Insomnia's "Enabled" toggle off: the scheme is configured but not sent.
  if (!auth?.type || auth.disabled === true) return { type: 'none' };

  switch (auth.type) {
    case 'none':
      // Explicit no-auth (our own exporter and some Insomnia versions emit
      // this) — not an unsupported scheme, so no warning.
      return { type: 'none' };
    case 'basic':
      return {
        type: 'basic',
        basic: {
          username: getAuthString(auth, 'username') ?? '',
          password: getAuthString(auth, 'password') ?? '',
        },
      };
    case 'bearer':
      return {
        type: 'bearer',
        bearer: { token: getAuthString(auth, 'token') ?? '' },
      };
    case 'apikey':
      return {
        type: 'api-key',
        apiKey: {
          key: getAuthString(auth, 'key') ?? '',
          value: getAuthString(auth, 'value') ?? '',
          in: getAuthString(auth, 'addTo') === 'queryParams' ? 'query' : 'header',
        },
      };
    case 'oauth2': {
      // Preserve every documented OAuth2 flow field so users don't have to
      // re-enter the entire flow configuration after import.
      const oauth2: NonNullable<AuthConfig['oauth2']> = {
        accessToken: getAuthString(auth, 'accessToken') ?? '',
      };
      const grantType = mapInsomniaGrantType(getAuthString(auth, 'grantType'));
      if (grantType) oauth2.grantType = grantType;
      const clientId = getAuthString(auth, 'clientId');
      if (clientId) oauth2.clientId = clientId;
      const clientSecret = getAuthString(auth, 'clientSecret');
      if (clientSecret) oauth2.clientSecret = clientSecret;
      const tokenUrl = getAuthString(auth, 'accessTokenUrl') ?? getAuthString(auth, 'tokenUrl');
      if (tokenUrl) oauth2.tokenUrl = tokenUrl;
      const authorizationUrl = getAuthString(auth, 'authorizationUrl');
      if (authorizationUrl) oauth2.authorizationUrl = authorizationUrl;
      const scope = getAuthString(auth, 'scope');
      if (scope) oauth2.scope = scope;
      const redirectUri = getAuthString(auth, 'redirectUri') ?? getAuthString(auth, 'redirectUrl');
      if (redirectUri) oauth2.redirectUri = redirectUri;
      // Password grant only
      const username = getAuthString(auth, 'username');
      if (username) oauth2.username = username;
      const password = getAuthString(auth, 'password');
      if (password) oauth2.password = password;
      return { type: 'oauth2', oauth2 };
    }
    case 'digest':
      return {
        type: 'digest',
        digest: {
          username: getAuthString(auth, 'username') ?? '',
          password: getAuthString(auth, 'password') ?? '',
        },
      };
    default:
      // Unsupported auth (oauth1, ntlm, awsv4, hawk, …) — surface as a warning
      // rather than silently dropping it.
      warnings.push({ kind: 'unsupported-auth', authType: auth.type, requestName });
      return { type: 'none' };
  }
}
