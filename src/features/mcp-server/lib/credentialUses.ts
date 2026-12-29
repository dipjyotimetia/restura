/**
 * Which credentials saved requests carry, and to which URL (pure). One reading
 * for every tool, so what counts as a credential cannot differ between them.
 */

import { isConfiguredAuth, isNoAuth, storedAuth } from '@shared/auth/inheritance';
import { redactBodyForAgent } from '@shared/mcp-server/redaction';
import { isMcpOAuthFlow } from '@shared/protocol/mcp-auth';
import { isSecretFieldName } from '@shared/secrets/key-value-redaction';
import { isManualProxyType, type ProxyConfig } from '@shared/types/security';
import { hasVariableToken, scanVariableTokens } from '@shared/variables/tokens';
import { renewableLogin } from '@/features/auth/lib/loginSessions';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  Environment,
  RequestBody,
  ScopedVariable,
} from '@/types';
import { type CardText, cardOrigin, line } from './cardText';
import { redactKeyValues, redactSavedUrl } from './savedRedaction';
import { canAssembleName, secretsBehind } from './secretVariables';
import { ancestorFolders, locateItem } from './tree';

/**
 * The auth `node` is sent with (a request item) or hands down (a collection or
 * folder): its own, else `inherited`, but nothing when it is set to "No Auth".
 */
export function effectiveAuth(
  node: object,
  inherited: AuthConfig | undefined
): AuthConfig | undefined {
  const own = storedAuth(node);
  if (isConfiguredAuth(own)) return own;
  return isNoAuth(node) ? undefined : inherited;
}

/** Whether any auth is set anywhere in a collection (collection, folders, requests). */
export function collectionHasAuth(collection: Collection): boolean {
  const walk = (items: CollectionItem[]): boolean =>
    items.some(
      (item) =>
        isConfiguredAuth(item.auth) ||
        isConfiguredAuth((item.request as { auth?: AuthConfig } | undefined)?.auth) ||
        walk(item.items ?? [])
    );
  return isConfiguredAuth(collection.auth) || walk(collection.items);
}

/**
 * The login servers a send with this (effective) auth can contact before the
 * request itself: the token URL it renews an expired login at (`renews`), and
 * the issuer of an MCP sign-in, which is empty when the MCP server names it.
 */
export function loginServers(
  auth: AuthConfig,
  requestType: string
): Array<{ url: string; renews: boolean }> {
  const login = renewableLogin(auth);
  return [
    ...(login ? [{ url: login.tokenUrl, renews: true }] : []),
    ...(requestType === 'mcp' && isMcpOAuthFlow(auth)
      ? [{ url: auth.oauth2?.issuer ?? '', renews: false }]
      : []),
  ];
}

/** The proxy a request sets for itself, as `scheme://host:port`. */
export function requestProxy(proxy: ProxyConfig | undefined): string | undefined {
  return proxy?.enabled && isManualProxyType(proxy.type) && proxy.host.trim()
    ? `${proxy.type}://${proxy.host.trim()}:${proxy.port}`
    : undefined;
}

/** Items at one place in a collection: directly in a folder, or at the root. */
export interface Placed {
  collection: Collection;
  folderId?: string | undefined;
  items: readonly CollectionItem[];
}

type Scopes = ReadonlyArray<readonly ScopedVariable[]>;

interface Carried {
  /** The credential, as a card names it. */
  carries: CardText;
  /** The credential itself, as saved. Only to compare: it never goes on a card. */
  credential: string;
  /**
   * Written out in the request. An agent that writes one brings its own, so it
   * only matters when one that was saved before goes to another server.
   */
  isLiteral?: boolean;
  /** Saved but switched off: not sent, and still a credential of the user when it is switched on. */
  isOff?: boolean;
  /** Says whether it is a credential at all, where that takes time to find out. */
  isSecret?: () => boolean;
}

/** A credential the send of a saved request carries, and where to. */
export interface CredentialUse extends Carried {
  collectionId: string;
  itemId: string;
  name: string;
  /** Its URL, or that of a login server. As saved, with its `{{variables}}`. */
  url: string;
  /** Who can read it on the way there: the request's own proxy, or anyone without a certificate check. */
  via: CardText;
  /** The secrets that its variables bring in, as `secretsBehind` names them. */
  secrets: ReadonlySet<string>;
  /** Variables the send also resolves with, the outermost scope first. */
  variables: Scopes;
}

interface Row {
  key?: unknown;
  value?: unknown;
  enabled?: unknown;
  secret?: unknown;
}

const rowsIn = (value: unknown): Row[] =>
  Array.isArray(value) ? value.filter((row) => row !== null && typeof row === 'object') : [];

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The query in the text of a URL, as rows. */
const queryRows = (url: string): Row[] =>
  (/\?([^#]*)/.exec(url)?.[1] ?? '').split('&').map((pair) => {
    const [key = '', ...value] = pair.split('=');
    return { key: decoded(key), value: value.join('=') };
  });

const ROW_KINDS = { headers: 'header', params: 'parameter', metadata: 'metadata' } as const;

/** Marked secret, or named or shaped like one, as the tools that read a request for an agent see it. */
function isCredentialRow(row: Row): boolean {
  const key = typeof row.key === 'string' ? row.key.trim() : '';
  const value = String(row.value ?? '');
  if (!key || !value) return false;
  if (row.secret === true || isSecretFieldName(key)) return true;
  // The name is only known when it is sent.
  if (hasVariableToken(key) && hasVariableToken(value)) return true;
  return redactKeyValues([{ id: '', key, value, enabled: true }])[0]?.value !== value;
}

/** What is in front of the `@` of a URL, whose scheme can be a variable. */
const URL_LOGIN = /^\s*(?:(?:[a-z][a-z0-9+.-]*|\{\{[^{}]+\}\}):\/\/)?([^/\\?#]*)@/i;
/** A URL whose whole host, or all in front of its path, is one variable. */
const URL_HOST_VARIABLE =
  /^\s*(?:[a-z][a-z0-9+.-]*:\/\/)?\{\{([^{}]+)\}\}(?::\d+)?(?=[/\\?#]|\s*$)/i;

/** Not sent, or read apart from the rest of the request. */
const APART = ['id', 'name', 'description', 'auth', 'preRequestScript', 'testScript'];

/** Every text below `value` that is sent. */
function* textsIn(value: unknown): Generator<string> {
  if (typeof value === 'string') {
    yield value;
  } else if (value !== null && typeof value === 'object') {
    if ((value as Row).enabled === false) return;
    for (const child of Object.values(value)) yield* textsIn(child);
  }
}

const namesIn = (text: string): string[] => scanVariableTokens(text).map(({ name }) => name);

interface RequestFacts {
  /** Credentials by name or shape. */
  carried: Carried[];
  /** The variable that names its server. The server does not get to know a secret of that name. */
  hostVariable?: string | undefined;
  /** Names of the variables anywhere else in it. */
  variables: ReadonlySet<string>;
}

/** Saved requests are never changed in place, so each version of one is read once. */
const factsByRequest = new WeakMap<object, RequestFacts>();

/**
 * What a request itself carries: rows and a URL login that hold a credential,
 * and text that the read tools would mask. A variable anywhere else can hold a
 * secret as well (an agent can put one in a header of any name, or in the body).
 */
function factsOf(request: Record<string, unknown>): RequestFacts {
  const known = factsByRequest.get(request);
  if (known) return known;
  const carried: Carried[] = [];
  const rest: Record<string, unknown> = { ...request };
  for (const field of APART) delete rest[field];
  const settings = request.settings as { proxy?: ProxyConfig } | undefined;
  // The proxy login goes to the proxy, not to the server.
  if (settings?.proxy)
    rest.settings = { ...settings, proxy: { ...settings.proxy, auth: undefined } };
  const takeRows = (rows: Row[], kind: string): Row[] =>
    rows.filter((row) => {
      if (!isCredentialRow(row)) return true;
      const key = String(row.key).trim();
      const isLiteral = !hasVariableToken(`${key}${String(row.value)}`);
      const credential = `${kind} ${key.toLowerCase()}: ${String(row.value)}`;
      const isOff = row.enabled === false;
      carried.push({ carries: line`the “${key}” ${kind}`, credential, isLiteral, isOff });
      return false;
    });
  for (const [field, kind] of Object.entries(ROW_KINDS)) {
    rest[field] = takeRows(rowsIn(rest[field]), kind);
  }
  const body = (request.body ?? {}) as Partial<RequestBody>;
  rest.body = { ...body, formData: takeRows(rowsIn(body.formData), 'field') };
  const url = String(request.url ?? '');
  const login = URL_LOGIN.exec(url);
  if (login) {
    const [, credential = ''] = login;
    const isLiteral = !hasVariableToken(credential);
    carried.push({
      carries: line`the login in its URL`,
      credential: `login ${credential}`,
      isLiteral,
    });
  }
  // Read as text, not as a row: `rest` keeps what is not a credential.
  const afterLogin = url.slice(login?.[0].length ?? 0);
  const inUrl = carried.length;
  rest.url = [
    afterLogin.replace(URL_HOST_VARIABLE, '').split('?')[0],
    ...takeRows(queryRows(url), 'parameter').map(({ key, value }) => `${key}=${value}`),
  ];
  if (!login && carried.length === inUrl && redactSavedUrl(url) !== url) {
    carried.push({ carries: line`a secret in its URL`, credential: 'url', isLiteral: true });
  }
  // Text of another body type stays saved, and is not sent.
  const { raw, graphqlVariables, ...noBody } = body;
  if (body.type === 'none') rest.body = noBody;
  const texts = [
    ...(body.type === 'none' ? [] : textsIn([raw, graphqlVariables])),
    ...textsIn([request.message, request.defaultParams]),
  ];
  if (texts.some((text) => text !== '')) {
    let isSecret: boolean | undefined;
    carried.push({
      carries: line`a secret in its body`,
      credential: 'body',
      isLiteral: true,
      isSecret: () => {
        isSecret ??= texts.some(
          (text) => redactBodyForAgent(text, { redact: true, maxChars: 0 }).redactions > 0
        );
        return isSecret;
      },
    });
  }
  const sent = [...textsIn(rest)];
  for (const text of [url, ...sent].filter(canAssembleName)) {
    carried.push({
      carries: line`a variable whose name is put together when it is sent`,
      credential: `assembled ${text}`,
    });
  }
  const facts = {
    carried,
    hostVariable: URL_HOST_VARIABLE.exec(afterLogin)?.[1]?.trim(),
    variables: new Set(sent.flatMap(namesIn)),
  };
  factsByRequest.set(request, facts);
  return facts;
}

/** The URLs a saved item connects to: a request's, or those of a Kafka or MQTT preset. */
function urlsOf(request: Record<string, unknown>): string[] {
  const { brokerUrl, bootstrapBrokers } = (request.connection ?? {}) as Record<string, unknown>;
  return [request.url, brokerUrl, bootstrapBrokers]
    .flat()
    .filter((url): url is string => typeof url === 'string');
}

/** A preset names a user; the password is in the keychain. */
function hasSavedLogin(request: Record<string, unknown>): boolean {
  const { username, sasl } = (request.connection ?? {}) as Record<string, unknown>;
  return Boolean(username || sasl);
}

/** The servers and settings that let others read what is sent. */
function viaOf(request: Record<string, unknown>): CardText {
  const { proxy, verifySsl } = (request.settings ?? {}) as {
    proxy?: ProxyConfig;
    verifySsl?: boolean;
  };
  const through = requestProxy(proxy);
  return line`${through ? line` through proxy ${cardOrigin(through)}` : ''}${
    verifySsl === false ? ', without checking its certificate' : ''
  }`;
}

/** Every credential that a send of a request among `items`, at any depth, carries. */
export function credentialUses(
  { collection, folderId, items }: Placed,
  environments: readonly Environment[],
  globals: Record<string, string> = {}
): CredentialUse[] {
  const found: CredentialUse[] = [];
  const outer: ScopedVariable[] = [
    ...Object.entries(globals).map(([key, value]) => ({ id: key, key, value, enabled: true })),
    ...environments
      .filter(({ collectionId }) => collectionId === undefined || collectionId === collection.id)
      .flatMap(({ variables }) => variables ?? []),
  ];
  const add = (
    item: CollectionItem,
    auth: AuthConfig | undefined,
    variables: Scopes,
    behind: (name: string) => ReadonlySet<string>
  ) => {
    const request = item.request as unknown as Record<string, unknown> | undefined;
    const urls = request ? urlsOf(request) : [];
    if (!request || urls.length === 0) return;
    const facts = factsOf(request);
    const place = { collectionId: collection.id, itemId: item.id, name: item.name, variables };
    const secretsIn = (names: readonly string[]) =>
      new Set(names.flatMap((name) => [...behind(name)]));
    const push = (url: string, via: CardText, carried: Carried) =>
      found.push({
        ...place,
        url,
        via,
        ...carried,
        secrets: secretsIn(namesIn(carried.credential)),
      });
    const authText = JSON.stringify(auth);
    const all: Carried[] = [
      ...(auth ? [{ carries: line`${auth.type} credentials`, credential: authText }] : []),
      ...(hasSavedLogin(request)
        ? [{ carries: line`its saved login`, credential: 'saved login' }]
        : []),
      ...facts.carried,
      ...[...facts.variables]
        .filter((name) => behind(name).size > 0)
        .concat(
          // Its value can hold more than a host: a login, or another variable.
          facts.hostVariable !== undefined &&
            !facts.variables.has(facts.hostVariable) &&
            [...behind(facts.hostVariable)].some((secret) => secret !== facts.hostVariable)
            ? [facts.hostVariable]
            : []
        )
        .map((name) => ({ carries: line`{{${name}}}`, credential: `variable {{${name}}}` })),
    ];
    const via = all.length > 0 ? viaOf(request) : line``;
    for (const url of urls) for (const carried of all) push(url, via, carried);
    const proxy = (request.settings as { proxy?: ProxyConfig } | undefined)?.proxy;
    const proxyUrl = requestProxy(proxy);
    if (proxyUrl && proxy?.auth) {
      const credential = `proxy ${JSON.stringify(proxy.auth)}`;
      const isLiteral = !hasVariableToken(credential);
      push(proxyUrl, line``, { carries: line`its proxy login`, credential, isLiteral });
    }
    if (auth?.type !== 'oauth2') return;
    // The token URL also where only the user can renew the login: the client secret goes there.
    const logins = loginServers(auth, String(request.type ?? '')).map(({ url }) => url);
    for (const url of new Set([...logins, auth.oauth2?.tokenUrl])) {
      if (!url) continue;
      const carries = line`its OAuth 2.0 login`;
      push(url, line``, { carries, credential: `login ${authText}` });
    }
  };
  const behindByScopes = new Map<Scopes, ReturnType<typeof secretsBehind>>();
  const behindOf = (variables: Scopes) => {
    const behind = behindByScopes.get(variables) ?? secretsBehind([...outer, ...variables.flat()]);
    behindByScopes.set(variables, behind);
    return behind;
  };
  const walk = (
    below: readonly CollectionItem[],
    inherited: AuthConfig | undefined,
    variables: Scopes
  ) => {
    const behind = behindOf(variables);
    for (const item of below) {
      const auth = effectiveAuth(item, inherited);
      if (item.type === 'request') add(item, auth, variables, behind);
      else {
        // The same array for a folder without variables, so what is worked out for it is shared.
        const own = item.variables?.length ? [...variables, item.variables] : variables;
        walk(item.items ?? [], auth, own);
      }
    }
  };
  const folder = folderId === undefined ? undefined : locateItem([collection], folderId)?.item;
  const above = folder ? [...(ancestorFolders(collection.items, folder.id) ?? []), folder] : [];
  walk(
    items,
    above.reduce<AuthConfig | undefined>(
      (inherited, node) => effectiveAuth(node, inherited),
      effectiveAuth(collection, undefined)
    ),
    [collection.variables ?? [], ...above.map(({ variables }) => variables ?? [])]
  );
  return found;
}
