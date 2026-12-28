/**
 * File Collection Schema (Restura legacy format)
 *
 * @deprecated New code should target the OpenCollection v1.0.0 spec via
 * `@shared/opencollection`. This module is kept because the CLI runner
 * (`cli/src/runner/collectionLoader.ts`) still loads collections saved in
 * the legacy layout. Removal is tracked in the Phase 1/3
 * roadmap.
 *
 * Legacy on-disk layout:
 *
 * collection/
 *   _collection.yaml     # Collection metadata
 *   folder/
 *     _folder.yaml       # Folder metadata
 *     request.http.yaml  # HTTP request
 *     service.grpc.yaml  # gRPC request
 *
 * The new OpenCollection layout uses `opencollection.yml` + slugified
 * `.yaml` files (one per request, with type discriminated by `info.type`).
 */

import { z } from 'zod';
import {
  authConfigSchema,
  httpMethodSchema,
  keyValueSchema,
  requestSettingsSchema,
} from '../schemas/app';

// Collection file metadata stored in _collection.yaml
export const fileCollectionMetaSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  auth: authConfigSchema.optional(),
  // `secret` must survive the parse: a value-less secret would otherwise load
  // as an empty plaintext value and shadow the one supplied at run time.
  variables: z
    .array(keyValueSchema.omit({ id: true }).extend({ secret: z.boolean().optional() }))
    .optional(),
});

// Key-value without ID (IDs are generated at load time)
export const fileKeyValueSchema = z.object({
  key: z.string(),
  value: z.string(),
  enabled: z.boolean().default(true),
  description: z.string().optional(),
  // Secret variables are written value-less (see collection-export-redactor);
  // preserve the flag so they re-import as secret rather than empty plaintext.
  secret: z.boolean().optional(),
});

// Auth config for files (same as app)
export const fileAuthConfigSchema = authConfigSchema;

// HTTP request file format (stored as .http.yaml)
export const fileHttpRequestSchema = z.object({
  name: z.string().min(1),
  method: httpMethodSchema,
  url: z.string(),
  headers: z.array(fileKeyValueSchema).optional(),
  params: z.array(fileKeyValueSchema).optional(),
  body: z
    .object({
      type: z.enum([
        'none',
        'json',
        'xml',
        'form-data',
        'x-www-form-urlencoded',
        'binary',
        'text',
        'graphql',
        'protobuf',
        'multipart-mixed',
      ]),
      raw: z.string().optional(),
      formData: z.array(z.any()).optional(),
      binary: z.any().optional(),
      multipartParts: z.array(z.any()).optional(),
    })
    .optional(),
  auth: fileAuthConfigSchema.optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional(),
  settings: requestSettingsSchema.partial().optional(),
});

// gRPC request file format (stored as .grpc.yaml)
export const fileGrpcRequestSchema = z.object({
  name: z.string().min(1),
  methodType: z.enum(['unary', 'server-streaming', 'client-streaming', 'bidirectional-streaming']),
  url: z.string(),
  service: z.string(),
  method: z.string(),
  metadata: z.array(fileKeyValueSchema).optional(),
  message: z.string().optional(),
  auth: fileAuthConfigSchema.optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional(),
});

// SSE request file format (stored as .sse.yaml)
export const fileSseRequestSchema = z.object({
  name: z.string().min(1),
  url: z.string(),
  headers: z.array(fileKeyValueSchema).optional(),
  params: z.array(fileKeyValueSchema).optional(),
  auth: fileAuthConfigSchema.optional(),
  eventFilter: z.array(z.string()).optional(),
  reconnectOnResume: z.boolean().optional(),
  autoReconnect: z.boolean().optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional(),
});

// MCP request file format (stored as .mcp.yaml)
export const fileMcpRequestSchema = z.object({
  name: z.string().min(1),
  url: z.string(),
  transport: z.enum(['streamable-http', 'http-sse', 'stdio']),
  stdio: z
    .object({
      command: z.string(),
      args: z.array(z.string()).optional(),
      cwd: z.string().optional(),
      env: z.array(fileKeyValueSchema).optional(),
    })
    .optional(),
  headers: z.array(fileKeyValueSchema).optional(),
  auth: fileAuthConfigSchema.optional(),
  roots: z.array(z.object({ uri: z.string(), name: z.string().optional() })).optional(),
  defaultMethod: z.string().optional(),
  defaultParams: z.string().optional(),
  preRequestScript: z.string().optional(),
  testScript: z.string().optional(),
});

export const FILE_EXTENSIONS = {
  COLLECTION_META: '_collection.yaml',
  FOLDER_META: '_folder.yaml',
  HTTP_REQUEST: '.http.yaml',
  GRPC_REQUEST: '.grpc.yaml',
  SSE_REQUEST: '.sse.yaml',
  MCP_REQUEST: '.mcp.yaml',
} as const;

// Helper to determine request type from filename
// Order matters: longer/more-specific suffixes are checked first.
export function getRequestTypeFromFilename(
  filename: string
): 'http' | 'grpc' | 'sse' | 'mcp' | null {
  if (filename.endsWith(FILE_EXTENSIONS.HTTP_REQUEST)) return 'http';
  if (filename.endsWith(FILE_EXTENSIONS.GRPC_REQUEST)) return 'grpc';
  if (filename.endsWith(FILE_EXTENSIONS.SSE_REQUEST)) return 'sse';
  if (filename.endsWith(FILE_EXTENSIONS.MCP_REQUEST)) return 'mcp';
  return null;
}
