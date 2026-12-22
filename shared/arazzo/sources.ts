/**
 * Resolves Arazzo step targets (`operationId`, `operationPath`, `channelPath`)
 * against already-loaded OpenAPI 3.x and AsyncAPI 3.x source descriptions.
 *
 * Loading the documents is the backend's job (the CLI reads files and fetches
 * through its guarded fetcher; the app takes uploaded files), so this module
 * stays transport-free.
 */

import { isRecord } from '../object-keys';
import type { ArazzoDocument, ArazzoStep } from './document';
import { resolveJsonPointer } from './expression';

export interface ArazzoLoadedSource {
  type: 'openapi' | 'asyncapi';
  url: string;
  document: unknown;
}

/** Loaded source descriptions keyed by their Arazzo `name`. */
export type ArazzoSources = Record<string, ArazzoLoadedSource>;

export type ArazzoMessageProtocol = 'kafka' | 'mqtt' | 'sse';

export interface ArazzoHttpTarget {
  kind: 'http';
  source: string;
  method: string;
  pathTemplate: string;
  /** Empty when the description declares no usable server. */
  serverUrl: string;
  defaultContentType?: string;
  /** Parameters the OpenAPI operation (and its path item) declares. */
  declaredParameters: Array<{ name: string; in: string }>;
}

export interface ArazzoMessageTarget {
  kind: 'message';
  source: string;
  action: 'send' | 'receive';
  protocol: ArazzoMessageProtocol;
  serverName?: string;
  /** `kafka://host:port`, `mqtts://host:port`, `https://host/path`, … */
  serverUrl: string;
  /** Kafka topic, MQTT topic or SSE path. */
  address: string;
  /** AsyncAPI correlation location, e.g. `$message.payload#/orderId`. */
  correlationLocation?: string;
  /** The server declares a security requirement (unsupported for brokers). */
  requiresAuth: boolean;
}

export type ArazzoResolvedTarget = ArazzoHttpTarget | ArazzoMessageTarget;

export type ResolveResult =
  { ok: true; target: ArazzoResolvedTarget } | { ok: false; message: string };

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** Classifies a loaded description; `undefined` when it is a supported version. */
export function unsupportedSourceReason(
  type: string | undefined,
  document: unknown
): string | undefined {
  if (!isRecord(document)) return 'The source description is not an object.';
  if (type === 'openapi' || (type === undefined && 'openapi' in document)) {
    if (typeof document.swagger === 'string') return 'Swagger 2.0 descriptions are not supported.';
    if (typeof document.openapi !== 'string' || !document.openapi.startsWith('3.')) {
      return 'Only OpenAPI 3.x descriptions are supported.';
    }
    return undefined;
  }
  if (type === 'asyncapi') {
    if (typeof document.asyncapi !== 'string' || !document.asyncapi.startsWith('3.')) {
      return 'Only AsyncAPI 3.x descriptions are supported.';
    }
    return undefined;
  }
  return `Source type '${type ?? 'unknown'}' is not supported.`;
}

function localRef(document: unknown, value: unknown, depth = 0): unknown {
  if (depth > 16 || !isRecord(value) || typeof value.$ref !== 'string') return value;
  if (!value.$ref.startsWith('#')) return undefined;
  return localRef(document, resolveJsonPointer(document, value.$ref.slice(1)), depth + 1);
}

function substituteVariables(url: string, variables: unknown): string {
  if (!isRecord(variables)) return url;
  return url.replace(/\{([^}]+)\}/g, (whole, name: string) => {
    const variable = variables[name];
    return isRecord(variable) && variable.default !== undefined ? String(variable.default) : whole;
  });
}

function openApiServer(candidates: unknown[], sourceUrl: string): string {
  for (const list of candidates) {
    if (!Array.isArray(list) || !isRecord(list[0]) || typeof list[0].url !== 'string') continue;
    const url = substituteVariables(list[0].url, list[0].variables);
    if (/^https?:\/\//i.test(url)) return url;
    if (/^https?:\/\//i.test(sourceUrl)) {
      try {
        return new URL(url, sourceUrl).toString();
      } catch {
        return '';
      }
    }
    return '';
  }
  return '';
}

function httpTarget(
  source: string,
  loaded: ArazzoLoadedSource,
  path: string,
  method: string
): ArazzoHttpTarget | undefined {
  const doc = loaded.document;
  if (!isRecord(doc) || !isRecord(doc.paths)) return undefined;
  const pathItem = doc.paths[path];
  if (!isRecord(pathItem)) return undefined;
  const operation = pathItem[method];
  if (!isRecord(operation)) return undefined;
  const requestBody = localRef(doc, operation.requestBody);
  const content = isRecord(requestBody) && isRecord(requestBody.content) ? requestBody.content : {};
  const defaultContentType = Object.keys(content)[0];
  const declaredParameters: ArazzoHttpTarget['declaredParameters'] = [];
  for (const list of [pathItem.parameters, operation.parameters]) {
    for (const entry of Array.isArray(list) ? list : []) {
      const parameter = localRef(doc, entry);
      if (
        isRecord(parameter) &&
        typeof parameter.name === 'string' &&
        typeof parameter.in === 'string'
      ) {
        declaredParameters.push({ name: parameter.name, in: parameter.in });
      }
    }
  }
  return {
    kind: 'http',
    source,
    method: method.toUpperCase(),
    pathTemplate: path,
    serverUrl: openApiServer([operation.servers, pathItem.servers, doc.servers], loaded.url),
    ...(defaultContentType ? { defaultContentType } : {}),
    declaredParameters,
  };
}

function findOpenApiOperation(
  source: string,
  loaded: ArazzoLoadedSource,
  operationId: string
): ArazzoHttpTarget | undefined {
  const doc = loaded.document;
  if (!isRecord(doc) || !isRecord(doc.paths)) return undefined;
  for (const [path, pathItem] of Object.entries(doc.paths)) {
    if (!isRecord(pathItem)) continue;
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (isRecord(operation) && operation.operationId === operationId) {
        return httpTarget(source, loaded, path, method);
      }
    }
  }
  return undefined;
}

function protocolOf(raw: string): { protocol: ArazzoMessageProtocol; secure: boolean } | undefined {
  switch (raw.toLowerCase()) {
    case 'kafka':
      return { protocol: 'kafka', secure: false };
    case 'kafka-secure':
      return { protocol: 'kafka', secure: true };
    case 'mqtt':
      return { protocol: 'mqtt', secure: false };
    case 'mqtts':
    case 'secure-mqtt':
      return { protocol: 'mqtt', secure: true };
    case 'sse':
    case 'http':
      return { protocol: 'sse', secure: false };
    case 'https':
      return { protocol: 'sse', secure: true };
    default:
      return undefined;
  }
}

function messageUrl(protocol: ArazzoMessageProtocol, secure: boolean, host: string, path: string) {
  const scheme =
    protocol === 'kafka'
      ? secure
        ? 'kafkas'
        : 'kafka'
      : protocol === 'mqtt'
        ? secure
          ? 'mqtts'
          : 'mqtt'
        : secure
          ? 'https'
          : 'http';
  return `${scheme}://${host}${path}`;
}

function asyncTarget(
  source: string,
  loaded: ArazzoLoadedSource,
  channelValue: unknown,
  action: 'send' | 'receive',
  messagesValue: unknown
): ArazzoMessageTarget | string {
  const doc = loaded.document;
  if (!isRecord(doc)) return 'The AsyncAPI description is not an object.';
  const channel = localRef(doc, channelValue);
  if (!isRecord(channel)) return 'The AsyncAPI channel could not be resolved.';
  const address = typeof channel.address === 'string' ? channel.address : undefined;
  if (!address) return 'The AsyncAPI channel has no address.';
  const servers = isRecord(doc.servers) ? doc.servers : {};
  let serverName: string | undefined;
  let server: unknown;
  if (Array.isArray(channel.servers) && channel.servers.length > 0) {
    const ref = channel.servers[0];
    server = localRef(doc, ref);
    if (isRecord(ref) && typeof ref.$ref === 'string') serverName = ref.$ref.split('/').pop();
  } else {
    serverName = Object.keys(servers)[0];
    server = serverName ? servers[serverName] : undefined;
  }
  if (!isRecord(server) || typeof server.host !== 'string' || typeof server.protocol !== 'string') {
    return 'The AsyncAPI channel has no server with a host and protocol.';
  }
  const protocol = protocolOf(server.protocol);
  if (!protocol)
    return `AsyncAPI protocol '${server.protocol}' is not supported (kafka, mqtt, sse).`;
  if (protocol.protocol === 'sse' && action === 'send') {
    return 'SSE channels can only be received from.';
  }
  const pathname = typeof server.pathname === 'string' ? server.pathname : '';
  const host = substituteVariables(server.host, server.variables);
  let correlationLocation: string | undefined;
  const messages = messagesValue ?? channel.messages;
  const messageList = Array.isArray(messages)
    ? messages
    : isRecord(messages)
      ? Object.values(messages)
      : [];
  for (const entry of messageList) {
    const message = localRef(doc, entry);
    const correlation = isRecord(message) ? localRef(doc, message.correlationId) : undefined;
    if (isRecord(correlation) && typeof correlation.location === 'string') {
      correlationLocation = correlation.location;
      break;
    }
  }
  return {
    kind: 'message',
    source,
    action,
    protocol: protocol.protocol,
    ...(serverName ? { serverName } : {}),
    serverUrl: messageUrl(protocol.protocol, protocol.secure, host, pathname),
    address,
    ...(correlationLocation ? { correlationLocation } : {}),
    requiresAuth: Array.isArray(server.security) && server.security.length > 0,
  };
}

function findAsyncOperation(
  source: string,
  loaded: ArazzoLoadedSource,
  operationId: string,
  stepAction: string | undefined
): ArazzoMessageTarget | string | undefined {
  const doc = loaded.document;
  if (!isRecord(doc) || !isRecord(doc.operations)) return undefined;
  const operation = doc.operations[operationId];
  if (!isRecord(operation)) return undefined;
  const action = stepAction ?? operation.action;
  if (action !== 'send' && action !== 'receive') {
    return `AsyncAPI operation '${operationId}' has no send or receive action.`;
  }
  return asyncTarget(source, loaded, operation.channel, action, operation.messages);
}

/** Parses `{$sourceDescriptions.<name>.url}#/json/pointer`. */
function parseSourcePointer(value: string): { source: string; pointer: string } | undefined {
  const match = /^\{\$sourceDescriptions\.([A-Za-z0-9_-]+)\.url\}#(\/.*)$/.exec(value.trim());
  return match?.[1] && match[2] ? { source: match[1], pointer: match[2] } : undefined;
}

function decodePointerSegment(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** `$sourceDescriptions.<name>.<operationId>` → parts; bare ids return no source. */
export function splitOperationId(value: string): { source?: string; id: string } {
  const match = /^\$sourceDescriptions\.([A-Za-z0-9_-]+)\.(.+)$/.exec(value);
  return match?.[1] && match[2] ? { source: match[1], id: match[2] } : { id: value };
}

/** Resolves the step's operation or channel. Workflow steps are not targets. */
export function resolveStepTarget(
  step: ArazzoStep,
  document: ArazzoDocument,
  sources: ArazzoSources
): ResolveResult {
  const fail = (message: string): ResolveResult => ({ ok: false, message });
  const sourceFor = (name: string): ArazzoLoadedSource | undefined =>
    Object.hasOwn(sources, name) ? sources[name] : undefined;

  if (typeof step.operationId === 'string') {
    const { source, id } = splitOperationId(step.operationId);
    const candidates = source
      ? [source]
      : document.sourceDescriptions
          .filter((description) => isRecord(description) && description.type !== 'arazzo')
          .map((description) => description.name);
    const found: ArazzoResolvedTarget[] = [];
    for (const name of candidates) {
      const loaded = sourceFor(name);
      if (!loaded) {
        if (source) return fail(`Source description '${name}' is not loaded.`);
        continue;
      }
      const target =
        loaded.type === 'openapi'
          ? findOpenApiOperation(name, loaded, id)
          : findAsyncOperation(name, loaded, id, step.action);
      if (typeof target === 'string') return fail(target);
      if (target) found.push(target);
    }
    if (found.length === 0) return fail(`Operation '${step.operationId}' was not found.`);
    if (found.length > 1) {
      return fail(
        `Operation '${id}' exists in more than one source; use $sourceDescriptions.<name>.${id}.`
      );
    }
    return { ok: true, target: found[0] as ArazzoResolvedTarget };
  }

  const pathValue = step.operationPath ?? step.channelPath;
  if (typeof pathValue === 'string') {
    const parsed = parseSourcePointer(pathValue);
    if (!parsed) {
      return fail(`'${pathValue}' must look like {$sourceDescriptions.<name>.url}#/json/pointer.`);
    }
    const loaded = sourceFor(parsed.source);
    if (!loaded) return fail(`Source description '${parsed.source}' is not loaded.`);
    if (typeof step.operationPath === 'string') {
      const segments = parsed.pointer.split('/').slice(1).map(decodePointerSegment);
      if (loaded.type !== 'openapi' || segments.length !== 3 || segments[0] !== 'paths') {
        return fail('operationPath must point at #/paths/<path>/<method> in an OpenAPI source.');
      }
      const [, path, method] = segments as [string, string, string];
      const target = httpTarget(parsed.source, loaded, path, method);
      return target ? { ok: true, target } : fail(`Operation '${pathValue}' was not found.`);
    }
    if (loaded.type !== 'asyncapi') return fail('channelPath must point into an AsyncAPI source.');
    if (step.action !== 'send' && step.action !== 'receive') {
      return fail('A channelPath step needs action: send or receive.');
    }
    const channel = resolveJsonPointer(loaded.document, parsed.pointer);
    if (!isRecord(channel)) return fail(`Channel '${pathValue}' was not found.`);
    const target = asyncTarget(parsed.source, loaded, channel, step.action, undefined);
    return typeof target === 'string' ? fail(target) : { ok: true, target };
  }
  return fail('The step has no operationId, operationPath or channelPath.');
}

/** Applies a `--server` style override: keys `<source>` or `<source>.<server>`. */
export function applyServerOverride(
  target: ArazzoResolvedTarget,
  overrides: Record<string, string> | undefined
): ArazzoResolvedTarget {
  if (!overrides) return target;
  const specific =
    target.kind === 'message' && target.serverName
      ? overrides[`${target.source}.${target.serverName}`]
      : undefined;
  const override = specific ?? overrides[target.source];
  return override ? { ...target, serverUrl: override } : target;
}
