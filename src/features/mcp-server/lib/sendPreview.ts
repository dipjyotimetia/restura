/**
 * What a send will put on the wire, as approval-card lines (ADR 0041). Text is
 * resolved with the collection runner's own variables and the protocols' own
 * resolver, so the card and the send cannot disagree.
 *
 * Secret variables stay as `{{name}}` and credential rows show their name only.
 * A pre-request script can still change the request afterwards; the card names
 * the scripts that will run.
 */

import { resolveEffectiveAuth } from '@shared/auth/inheritance';
import { injectGraphQLBody } from '@shared/graphql/inject';
import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { applyPathVariables } from '@shared/protocol/path-variables';
import { buildProxyBody, isSendableRow } from '@shared/protocol/request-spec';
import { isSecretFieldName } from '@shared/secrets/key-value-redaction';
import { isReferenceOnly } from '@shared/secrets/reference-only';
import { expandVariablesInOrder } from '@shared/variables/resolver';
import { SecretVariableReferenceError } from '@shared/variables/secret-variable-token';
import { unresolvedHostVariable } from '@shared/variables/tokens';
import type { RunnableRequest } from '@/features/collections/lib/flattenRunnables';
import {
  requestSecretNames,
  startRunScope,
  varsForRequest,
} from '@/features/collections/lib/runScope';
import type { RunVariables } from '@/features/collections/lib/runVariables';
import { contractSourceFor } from '@/features/contracts/lib/contractCheck';
import { substituteJsonMessage } from '@/features/grpc/lib/grpcMessageVars';
import { resolveRequestScopeText, withoutSecretNames } from '@/lib/shared/resolveRequestScope';
import type {
  AuthConfig,
  Collection,
  CollectionRequest,
  FormDataItem,
  KeyValue,
  RequestBody,
} from '@/types';
import { block, type CardText, cardOrigin, cardUrl, group, line, longUrl, row } from './cardText';
import { loginServers, requestProxy } from './credentialUses';

type Resolve = (text: string) => string;
/** A saved request in its folder scope. Connection presets are saved too, but never run. */
export type PreviewedRequest = Pick<RunnableRequest, 'folderVariables' | 'inheritedAuth'> & {
  itemId?: string;
  request: CollectionRequest;
};

/** Resolves a field of `target` as its send does, leaving secret variables as written. */
function resolverFor(run: RunVariables, collection: Collection, target: PreviewedRequest): Resolve {
  const options = { collection, ...run };
  const secretNames = requestSecretNames(options, target);
  const values = withoutSecretNames(
    varsForRequest(startRunScope(options).beginIteration({}), target),
    secretNames
  );
  // The HTTP executor walks the variables twice, gRPC and MCP once.
  const secondWalk: Resolve =
    target.request.type === 'http'
      ? (text) => expandVariablesInOrder(text, Object.entries(values))
      : (text) => text;
  return (text) => {
    try {
      return resolveRequestScopeText(text, { values, secretNames, resolveVariables: secondWalk });
    } catch (error) {
      // The send refuses this field: a variable's value names a secret one.
      if (error instanceof SecretVariableReferenceError) return text;
      throw error;
    }
  };
}

function previewUrl(request: CollectionRequest, resolve: Resolve): string {
  const saved = 'url' in request && typeof request.url === 'string' ? request.url : '';
  if (request.type !== 'http') return resolve(saved);
  const url = applyPathVariables(resolve(saved), request.pathVariables, {
    resolve: (variable) => resolve(variable.value),
    encode: request.settings?.encodeUrlAutomatically !== false,
    keepToken: () => true,
  });
  // An unresolved `{{baseUrl}}` may bring its own scheme.
  return url.trim() === '' || url.trimStart().startsWith('{{') ? url : withDefaultScheme(url);
}

/** Leaves the `{{variables}}` in: what is saved, not what is sent. */
const AS_SAVED: Resolve = (text) => text;

type SentRow = KeyValue & Pick<FormDataItem, 'contentType'>;

function rowGroup(label: CardText, rows: readonly SentRow[] | undefined, resolve: Resolve) {
  return group(
    label,
    (rows ?? []).filter(isSendableRow).map((sent) => {
      const name = resolve(sent.key);
      const hidden =
        (sent.secret === true || isSecretFieldName(name)) &&
        // As saved, `{{token}}` says which credential it is and holds none.
        !(resolve === AS_SAVED && isReferenceOnly(sent.value));
      // A line of its own: within the row it could be mistaken for the value.
      const type = sent.contentType ? [line`Content-Type: ${sent.contentType}`] : [];
      return row(name, hidden ? null : resolve(sent.value), type);
    })
  );
}

function httpBodyLines(body: RequestBody | undefined, resolve: Resolve): CardText[] {
  if (!body) return [];
  if (body.type === 'graphql') {
    const { raw, graphqlVariables, graphqlOperationName } = injectGraphQLBody(body, resolve);
    return [
      ...(graphqlOperationName ? [line`GraphQL operation: ${graphqlOperationName}`] : []),
      ...block(line`GraphQL query`, raw),
      ...block(line`GraphQL variables`, graphqlVariables),
    ];
  }
  const label = line`Body (${body.type})`;
  if (body.type === 'form-data' || body.type === 'x-www-form-urlencoded') {
    const items = body.formData ?? [];
    const rows =
      body.type === 'form-data'
        ? items.map((item) =>
            item.type === 'file' ? { ...item, value: `(file “${item.fileName ?? 'file'}”)` } : item
          )
        : // Neither a file nor the type of a part can be urlencoded: the send drops them.
          items.filter((item) => item.type !== 'file').map(({ contentType: _, ...item }) => item);
    const lines = rowGroup(label, rows, resolve);
    if (lines.length > 0) return lines;
  }
  const { data } = buildProxyBody(body, { resolve });
  if (data && body.type === 'binary') {
    return [line`${label}: a file of about ${Math.ceil(data.length / 1366)} KB`];
  }
  return block(label, data);
}

function contentLines(request: CollectionRequest, resolve: Resolve): CardText[] {
  switch (request.type) {
    case 'http':
      return [
        ...rowGroup(line`Query`, request.params, resolve),
        ...rowGroup(line`Headers`, request.headers, resolve),
        ...httpBodyLines(request.body, resolve),
      ];
    case 'sse':
      return [
        ...rowGroup(line`Query`, request.params, resolve),
        ...rowGroup(line`Headers`, request.headers, resolve),
      ];
    case 'grpc':
      return [
        line`Calls: ${resolve(`${request.service}/${request.method}`)}`,
        ...rowGroup(line`Metadata`, request.metadata, resolve),
        ...block(line`Message`, substituteJsonMessage(request.message, resolve)),
      ];
    case 'mcp':
      return [
        ...rowGroup(line`Headers`, request.headers, resolve),
        line`Calls: ${resolve(request.defaultMethod ?? '') || '(no method)'}`,
        ...block(line`Params`, resolve(request.defaultParams ?? '')),
      ];
    default:
      return [];
  }
}

/** Query, headers and body of a request as an agent wrote them, for the card that saves it. */
export function savedContent(request: CollectionRequest): CardText[] {
  const url = 'url' in request && typeof request.url === 'string' ? request.url : '';
  return [...longUrl(url), ...contentLines(request, AS_SAVED)];
}

/**
 * What the send contacts besides its URL, and what the request's own settings
 * let others see. An import can set these, so an agent can write them. The
 * proxy, certificate and redirect settings of the whole app are the user's own
 * and are not repeated on each card. Nor is the target of a redirect: only the
 * server that is asked knows it.
 */
function otherContacts(
  collection: Collection,
  { request, itemId }: PreviewedRequest,
  auth: AuthConfig,
  resolve: Resolve
): CardText[] {
  const lines: CardText[] = [];
  for (const login of loginServers(auth, request.type)) {
    const url = resolve(login.url);
    lines.push(
      login.renews
        ? line`Renews an expired login at: ${cardUrl(url)}`
        : url.trim()
          ? line`Signs in at: ${cardUrl(url)}`
          : line`Signs in at: the login server this MCP server names`,
      ...hiddenHostLines(url)
    );
  }
  if (request.type !== 'http') return lines;
  const { proxy, verifySsl, followAuthHeader, followRedirects } = request.settings ?? {};
  const through = requestProxy(proxy);
  if (through) lines.push(line`Through proxy: ${cardOrigin(through)}`);
  if (verifySsl === false) lines.push(line`Does not check the server’s certificate`);
  if (followAuthHeader === true && followRedirects !== false) {
    lines.push(line`Keeps the Authorization header when redirected to another host`);
  }
  const spec = request.body.type === 'graphql' ? undefined : contractSourceFor(collection, itemId);
  if (spec?.source === 'url' && spec.url)
    lines.push(line`Loads its API spec from: ${cardUrl(spec.url)}`);
  return lines;
}

/** Says so when the host itself is a variable whose value the card cannot show. */
function hiddenHostLines(url: string): CardText[] {
  const name = unresolvedHostVariable(url);
  return name === undefined
    ? []
    : [line`Not shown: {{${name}}} in the host part of the URL (secret, or not set yet)`];
}

export interface SendPreview {
  /** Method (HTTP) or protocol, then the URL as saved and, when it differs, as sent. */
  target: CardText[];
  /** Method, scheme and host. */
  origin: CardText;
  /** The auth it is sent with, and whether a folder or the collection hands it down. Type only. */
  auth: { type: string; inherited: boolean };
  /** Other servers the send contacts, and risky settings of the request. */
  contacts: CardText[];
  /** Query, headers and body, for the end of the card. Built on demand. */
  content: () => CardText[];
}

export function previewSend(
  run: RunVariables,
  collection: Collection,
  target: PreviewedRequest
): SendPreview {
  const { request } = target;
  const resolve = resolverFor(run, collection, target);
  const verb = request.type === 'http' ? request.method : request.type;
  const savedUrl = 'url' in request && typeof request.url === 'string' ? request.url : '';
  const url = previewUrl(request, resolve);
  // The runner's own rule for the auth a request is sent with.
  const own = 'auth' in request ? request.auth : undefined;
  const auth = own
    ? resolveEffectiveAuth(own, target.inheritedAuth ?? collection.auth)
    : { type: 'none' as const };
  return {
    target: [
      line`${verb} ${cardUrl(savedUrl)}`,
      ...(cardUrl(url).text !== cardUrl(savedUrl).text
        ? [line`Resolves to: ${verb} ${cardUrl(url)}`]
        : []),
      ...hiddenHostLines(url),
    ],
    origin: url.trim() ? line`${verb} ${cardOrigin(url)}` : line`${verb} (no URL)`,
    auth: { type: auth.type, inherited: auth.type !== 'none' && auth !== own },
    contacts: otherContacts(collection, target, auth, resolve),
    content: () => [
      ...longUrl(url),
      ...contentLines(request, resolve),
      ...(request.type === 'http' && httpBodyLines(request.body, resolve).length === 0
        ? [line`No body`]
        : []),
    ],
  };
}
