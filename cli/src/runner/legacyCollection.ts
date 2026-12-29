/** Restura's pre-OpenCollection layout: `_collection.yaml` plus one file per request. */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { isConfiguredAuth, resolveEffectiveAuth } from '@shared/auth/inheritance';
import {
  fileCollectionMetaSchema,
  fileGrpcRequestSchema,
  fileHttpRequestSchema,
  fileMcpRequestSchema,
  fileSseRequestSchema,
  getRequestTypeFromFilename,
} from '@shared/collections/legacy-file-schema';
import { resolveMcpEffectiveAuth } from '@shared/protocol/mcp-auth';
import type { AuthConfig, GrpcRequest, HttpRequest, McpRequest, SseRequest } from '@shared/types';
import * as yaml from 'js-yaml';
import { v4 as uuidv4 } from 'uuid';
import type {
  LoadedCollection,
  LoadedRequest,
  LoadedRequestType,
  LoadedRequestVariant,
} from './collectionLoader.js';
import { splitCollectionVariables } from './collectionVariables.js';

/** The protocols the layout stores as files. */
type LegacyRequestType = Exclude<LoadedRequestType, 'websocket'>;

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

let legacyWarned = false;
export function warnLegacyOnce(): void {
  if (legacyWarned) return;
  legacyWarned = true;
  process.stderr.write(
    '[restura] DEPRECATION: loading the legacy `_collection.yaml` layout. ' +
      'Re-export this collection from the Restura app to get the OpenCollection ' +
      'directory format (`opencollection.yml`). Legacy support will be removed in a future release.\n'
  );
}

export async function loadLegacyFileCollection(directoryPath: string): Promise<LoadedCollection> {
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
      if (parsed.roots) out.roots = parsed.roots as McpRequest['roots'] & object;
      if (parsed.defaultMethod) out.defaultMethod = parsed.defaultMethod;
      if (parsed.defaultParams) out.defaultParams = parsed.defaultParams;
      if (parsed.preRequestScript !== undefined) out.preRequestScript = parsed.preRequestScript;
      if (parsed.testScript !== undefined) out.testScript = parsed.testScript;
      return { type: 'mcp', request: out };
    }
  }
}
