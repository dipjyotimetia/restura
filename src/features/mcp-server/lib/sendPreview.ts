/**
 * What a send will put on the wire, as approval-card lines (ADR 0041). Text is
 * resolved with the collection runner's own variables and the protocols' own
 * resolver, so the card and the send cannot disagree.
 *
 * Secret variables stay as `{{name}}` and credential rows show their name only.
 * A pre-request script can still change the request afterwards; the card names
 * the scripts that will run.
 */

import { injectGraphQLBody } from '@shared/graphql/inject';
import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { applyPathVariables } from '@shared/protocol/path-variables';
import { buildProxyBody, isSendableRow } from '@shared/protocol/request-spec';
import { isSecretFieldName } from '@shared/secrets/key-value-redaction';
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
import { substituteJsonMessage } from '@/features/grpc/lib/grpcMessageVars';
import { resolveRequestScopeText, withoutSecretNames } from '@/lib/shared/resolveRequestScope';
import type { Collection, CollectionRequest, FormDataItem, KeyValue, RequestBody } from '@/types';
import { clip } from './tools/types';

type Resolve = (text: string) => string;
/** A saved request in its folder scope. Connection presets are saved too, but never run. */
export type PreviewedRequest = Pick<RunnableRequest, 'folderVariables'> & {
  request: CollectionRequest;
};

/** Body characters a card shows. The label says so when there are more. */
export const MAX_CARD_BODY_CHARS = 20_000;
const HIDDEN = '(value hidden)';

/**
 * Control and invisible characters spelled out, so text an agent wrote cannot
 * start a card line of its own or reorder one.
 */
function visible(text: string, keep = ''): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) =>
    keep.includes(char) ? char : `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`
  );
}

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
    resolve: (row) => resolve(row.value),
    encode: request.settings?.encodeUrlAutomatically !== false,
    keepToken: () => true,
  });
  // An unresolved `{{baseUrl}}` may bring its own scheme.
  return url.trim() === '' || url.trimStart().startsWith('{{') ? url : withDefaultScheme(url);
}

type CardRow = KeyValue & Pick<FormDataItem, 'contentType'>;

function rowBlock(label: string, rows: readonly CardRow[] | undefined, resolve: Resolve) {
  const lines = (rows ?? []).filter(isSendableRow).map((row) => {
    const name = resolve(row.key);
    const hidden = row.secret === true || isSecretFieldName(name);
    const value = hidden ? HIDDEN : visible(clip(resolve(row.value)));
    // A line of its own: within the row it could be mistaken for the value.
    const type = row.contentType ? `\n    Content-Type: ${visible(clip(row.contentType))}` : '';
    return `  ${visible(name)}: ${value}${type}`;
  });
  return lines.length > 0 ? [`${label}:\n${lines.join('\n')}`] : [];
}

function textBlock(label: string, text: string | undefined): string[] {
  if (!text) return [];
  const size =
    text.length > MAX_CARD_BODY_CHARS
      ? `first ${MAX_CARD_BODY_CHARS} of ${text.length} characters`
      : `${text.length} characters`;
  const shown = visible(text.slice(0, MAX_CARD_BODY_CHARS).replace(/\r\n/g, '\n'), '\n\t');
  return [`${label}, ${size}:\n${shown.replace(/^/gm, '  ')}`];
}

function httpBodyLines(body: RequestBody | undefined, resolve: Resolve): string[] {
  if (!body) return [];
  if (body.type === 'graphql') {
    const { raw, graphqlVariables, graphqlOperationName } = injectGraphQLBody(body, resolve);
    return [
      ...(graphqlOperationName ? [`GraphQL operation: ${visible(graphqlOperationName)}`] : []),
      ...textBlock('GraphQL query', raw),
      ...textBlock('GraphQL variables', graphqlVariables),
    ];
  }
  const label = `Body (${body.type})`;
  if (body.type === 'form-data' || body.type === 'x-www-form-urlencoded') {
    const items = body.formData ?? [];
    const rows =
      body.type === 'form-data'
        ? items.map((item) =>
            item.type === 'file' ? { ...item, value: `(file “${item.fileName ?? 'file'}”)` } : item
          )
        : // Neither a file nor the type of a part can be urlencoded: the send drops them.
          items.filter((item) => item.type !== 'file').map(({ contentType: _, ...item }) => item);
    const lines = rowBlock(label, rows, resolve);
    if (lines.length > 0) return lines;
  }
  const { data } = buildProxyBody(body, { resolve });
  if (data && body.type === 'binary') {
    return [`${label}: a file of about ${Math.ceil(data.length / 1366)} KB`];
  }
  return textBlock(label, data);
}

function contentLines(request: CollectionRequest, resolve: Resolve): string[] {
  switch (request.type) {
    case 'http': {
      const body = httpBodyLines(request.body, resolve);
      return [
        ...rowBlock('Query', request.params, resolve),
        ...rowBlock('Headers', request.headers, resolve),
        ...(body.length > 0 ? body : ['No body']),
      ];
    }
    case 'grpc':
      return [
        `Calls: ${visible(resolve(`${request.service}/${request.method}`))}`,
        ...rowBlock('Metadata', request.metadata, resolve),
        ...textBlock('Message', substituteJsonMessage(request.message, resolve)),
      ];
    case 'mcp':
      return [
        ...rowBlock('Headers', request.headers, resolve),
        `Calls: ${visible(resolve(request.defaultMethod ?? '')) || '(no method)'}`,
        ...textBlock('Params', resolve(request.defaultParams ?? '')),
      ];
    default:
      return [];
  }
}

export interface SendPreview {
  /** Method (HTTP) or protocol. */
  verb: string;
  /** The URL as saved, `{{variables}}` included. */
  savedUrl: string;
  /** The URL as sent, without its query rows. Secret variables stay as `{{name}}`. */
  url: string;
  /** A variable in the host part of the URL whose value the card cannot show. */
  hiddenHost?: string;
  /** Query, headers and body, for the end of the card. Built on demand. */
  content: () => string[];
}

export function previewSend(
  run: RunVariables,
  collection: Collection,
  target: PreviewedRequest
): SendPreview {
  const { request } = target;
  const resolve = resolverFor(run, collection, target);
  const url = previewUrl(request, resolve);
  const hiddenHost = unresolvedHostVariable(url);
  return {
    verb: request.type === 'http' ? request.method : request.type,
    savedUrl: visible('url' in request && typeof request.url === 'string' ? request.url : ''),
    url: visible(url),
    ...(hiddenHost !== undefined ? { hiddenHost } : {}),
    content: () => contentLines(request, resolve),
  };
}
