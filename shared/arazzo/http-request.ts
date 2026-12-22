/**
 * Builds the concrete HTTP request for an Arazzo step from its resolved
 * OpenAPI target, effective parameters and request body. Transport-free: the
 * backend's dispatcher sends it through its guarded executor.
 */

import { isRecord } from '../object-keys';
import type { ArazzoParameter, ArazzoRequestBody } from './document';
import {
  type ArazzoRuntimeContext,
  expressionTypeName,
  resolveArazzoValue,
  stringifyEmbedded,
} from './expression';
import type { ArazzoHttpTarget } from './sources';

export interface ArazzoBuiltRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  /** Values exposed as `$request.*` to criteria and outputs. */
  exchange: NonNullable<ArazzoRuntimeContext['request']>;
}

function decodeToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** Sets a JSON Pointer location inside a cloned payload; the parent must exist. */
export function setJsonPointer(root: unknown, pointer: string, value: unknown): unknown {
  if (pointer === '') return value;
  if (!pointer.startsWith('/')) throw new Error(`'${pointer}' is not a JSON Pointer.`);
  const clone = JSON.parse(JSON.stringify(root ?? null)) as unknown;
  const tokens = pointer.slice(1).split('/').map(decodeToken);
  const last = tokens.pop() as string;
  let parent: unknown = clone;
  for (const token of tokens) {
    if (Array.isArray(parent) && /^\d+$/.test(token)) parent = parent[Number(token)];
    else if (isRecord(parent) && Object.hasOwn(parent, token)) parent = parent[token];
    else throw new Error(`Replacement target '${pointer}' does not exist in the payload.`);
  }
  if (Array.isArray(parent)) {
    if (last === '-') parent.push(value);
    else if (/^\d+$/.test(last)) parent[Number(last)] = value;
    else throw new Error(`Replacement target '${pointer}' is not an array index.`);
  } else if (isRecord(parent)) {
    if (last === '__proto__' || last === 'constructor' || last === 'prototype') {
      throw new Error(`Replacement target '${pointer}' uses a forbidden key.`);
    }
    parent[last] = value;
  } else {
    throw new Error(`Replacement target '${pointer}' does not exist in the payload.`);
  }
  return clone;
}

function isJsonType(contentType: string): boolean {
  return /[/+]json\b/i.test(contentType);
}

/** Resolves a request body payload and applies JSON Pointer replacements. */
export function resolvePayload(
  requestBody: ArazzoRequestBody,
  context: ArazzoRuntimeContext,
  contentType: string
): unknown {
  let payload = resolveArazzoValue(requestBody.payload, context);
  const replacements = Array.isArray(requestBody.replacements) ? requestBody.replacements : [];
  if (replacements.length > 0 && typeof payload === 'string' && isJsonType(contentType)) {
    payload = JSON.parse(payload) as unknown;
  }
  for (const replacement of replacements) {
    const type = expressionTypeName(replacement.targetSelectorType) ?? 'jsonpointer';
    if (type !== 'jsonpointer')
      throw new Error(`Replacement target type '${type}' is not supported.`);
    payload = setJsonPointer(
      payload,
      replacement.target,
      resolveArazzoValue(replacement.value, context)
    );
  }
  return payload;
}

export function serializePayload(payload: unknown, contentType: string): string {
  if (typeof payload === 'string') return payload;
  if (/application\/x-www-form-urlencoded/i.test(contentType) && isRecord(payload)) {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(payload)) {
      if (value !== undefined) form.append(key, stringifyEmbedded(value));
    }
    return form.toString();
  }
  return JSON.stringify(payload ?? null);
}

export function buildHttpRequest(
  target: ArazzoHttpTarget,
  parameters: readonly ArazzoParameter[],
  requestBody: ArazzoRequestBody | undefined,
  context: ArazzoRuntimeContext
): ArazzoBuiltRequest {
  if (!/^https?:\/\//i.test(target.serverUrl)) {
    throw new Error(
      `Source '${target.source}' declares no absolute server URL; pass a server override for it.`
    );
  }
  const pathValues: Record<string, string> = {};
  const queryValues: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const query = new URLSearchParams();
  const cookies: string[] = [];
  for (const parameter of parameters) {
    const value = resolveArazzoValue(parameter.value, context);
    if (value === undefined) continue;
    const text = stringifyEmbedded(value);
    switch (parameter.in) {
      case 'path':
        pathValues[parameter.name] = text;
        break;
      case 'query':
        if (Array.isArray(value)) {
          for (const item of value) query.append(parameter.name, stringifyEmbedded(item));
        } else {
          query.append(parameter.name, text);
        }
        queryValues[parameter.name] = text;
        break;
      case 'header':
        headers[parameter.name] = text;
        break;
      case 'cookie':
        cookies.push(`${parameter.name}=${encodeURIComponent(text)}`);
        break;
      default:
        throw new Error(`Parameter '${parameter.name}' needs in: path, query, header or cookie.`);
    }
  }
  if (cookies.length > 0) headers.Cookie = cookies.join('; ');

  const path = target.pathTemplate.replace(/\{([^}]+)\}/g, (_whole, name: string) => {
    const value = pathValues[name];
    if (value === undefined) throw new Error(`Path parameter '${name}' has no value.`);
    return encodeURIComponent(value);
  });
  const base = target.serverUrl.replace(/\/+$/, '');
  const search = query.toString();
  const url = `${base}${path}${search ? `?${search}` : ''}`;

  let body: string | undefined;
  let bodyValue: unknown;
  if (requestBody && requestBody.payload !== undefined) {
    const contentType =
      requestBody.contentType ??
      target.defaultContentType ??
      (typeof requestBody.payload === 'string' ? 'text/plain' : 'application/json');
    bodyValue = resolvePayload(requestBody, context, contentType);
    body = serializePayload(bodyValue, contentType);
    if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = contentType;
    }
  }
  return {
    method: target.method,
    url,
    headers,
    ...(body === undefined ? {} : { body }),
    exchange: {
      headers,
      query: queryValues,
      path: pathValues,
      ...(bodyValue === undefined ? {} : { body: bodyValue }),
    },
  };
}

/** Parses a response body: JSON content types become structures, others stay text. */
export function parseResponseBody(body: string, headers: Record<string, string>): unknown {
  const contentType =
    Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  if (isJsonType(contentType) && body.trim() !== '') {
    try {
      return JSON.parse(body) as unknown;
    } catch {
      return body;
    }
  }
  return body;
}

/** Seconds from a `Retry-After` header (delta-seconds or HTTP-date), if any. */
export function retryAfterSeconds(headers: Record<string, string> | undefined): number | undefined {
  const raw = Object.entries(headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'retry-after'
  )?.[1];
  if (raw === undefined) return undefined;
  if (/^\d+$/.test(raw.trim())) return Number(raw.trim());
  const date = Date.parse(raw);
  return Number.isNaN(date) ? undefined : Math.max(0, (date - Date.now()) / 1000);
}
