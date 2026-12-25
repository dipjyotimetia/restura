import { z } from 'zod';

// Item-level objects are `z.looseObject`: what they hold is kept verbatim in the
// `_oc` bag, so a field Restura does not model must survive the parse instead
// of being dropped from the file on the next save.

const description = z.union([z.string(), z.null(), z.looseObject({ content: z.string() })]);

/**
 * Text in a row or URL. YAML reads an unquoted `8080` or `true` as a number or
 * boolean and an empty `value:` as null; refusing the whole document over one
 * of those helps nobody, so they become the text the author typed.
 */
const scalarText = z
  .union([z.string(), z.number(), z.boolean(), z.null()])
  .transform((value) => (value === null ? '' : String(value)));

/** A key with nothing under it: null, or '' under YAML's JSON schema (files on disk). */
const isBlank = (value: unknown) => value === null || value === '';

// `preprocess`, not a union: a union would hide which entry of a list is wrong.
/** A list whose key may have been left blank. */
const listOf = <T extends z.ZodType>(entry: T) =>
  z.preprocess((value) => (isBlank(value) ? [] : value), z.array(entry));

/** An object whose key may have been left blank. */
const mapOf = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (isBlank(value) ? {} : value), schema);

const author = z.looseObject({
  name: z.string().optional(),
  email: z.string().optional(),
  url: z.string().optional(),
});

const info = z.looseObject({
  name: z.string().min(1),
  summary: z.string().optional(),
  version: z.string().optional(),
  authors: listOf(author).optional(),
});

const variableValue = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  // Spec typed value, e.g. `{ type: number, data: '3' }`.
  z.looseObject({ type: z.string(), data: z.string() }),
]);

const variable = z.looseObject({
  name: z.string(),
  value: z
    .union([
      variableValue,
      // Variants keep their `title` too, which the spec requires.
      z.array(z.looseObject({ value: variableValue, selected: z.boolean().optional() })),
    ])
    .optional(),
  description: description.optional(),
  disabled: z.boolean().optional(),
});

const secretVariable = z.looseObject({
  secret: z.literal(true),
  name: z.string(),
  type: z.enum(['string', 'number', 'boolean', 'null', 'object']).optional(),
  description: description.optional(),
  disabled: z.boolean().optional(),
});

const environment = z.looseObject({
  name: z.string().min(1),
  color: z.string().optional(),
  description: description.optional(),
  // secretVariable must come first: it requires `secret: true`, so ordinary
  // variables still fall through to `variable`. With `variable` first, Zod
  // matched it for secret variables too and stripped the `secret` flag.
  variables: listOf(z.union([secretVariable, variable])).optional(),
  clientCertificates: listOf(z.unknown()).optional(),
  extends: z.string().optional(),
  dotEnvFilePath: z.string().optional(),
});

// A row is off when the spec's `disabled` or Restura's own `enabled` says so.
const httpHeader = z.object({
  name: scalarText,
  value: scalarText,
  enabled: z.boolean().optional(),
  disabled: z.boolean().optional(),
  description: description.optional(),
});

// Spec `HttpRequestParam.type`; absent reads as `query` (Restura's own exports
// before path variables carried none). `nameOnly` is Restura's own: sent without `=`.
const httpParam = httpHeader.extend({
  type: z.enum(['query', 'path']).optional(),
  nameOnly: z.boolean().optional(),
});

// NOTE: discriminator literals match the upstream OpenCollection v1.0.0 schema
// exactly: apikey (lowercase), awsv4, oauth1, oauth2, etc. Only `type` is
// required by the schema, so a half-filled block is valid. Fields Restura has
// no internal slot for (OAuth1 `privateKey`, AWS `profileName`, …) stay in the
// `_oc` bag; the Restura-only knobs travel in the `x-restura-auth` extension.
const optionalStrings = <K extends string>(...keys: K[]) =>
  Object.fromEntries(keys.map((key) => [key, scalarText.optional()])) as Record<
    K,
    z.ZodOptional<typeof scalarText>
  >;

const authBlock = z.union([
  // Same meaning as no block: the nearest folder's or collection's auth applies.
  z.literal('inherit'),
  z.discriminatedUnion('type', [
    z.looseObject({ type: z.literal('none') }),
    z.looseObject({ type: z.literal('basic'), ...optionalStrings('username', 'password') }),
    z.looseObject({ type: z.literal('bearer'), ...optionalStrings('token') }),
    z.looseObject({
      type: z.literal('apikey'),
      ...optionalStrings('key', 'value'),
      placement: z.enum(['header', 'query']).optional(),
    }),
    z.looseObject({ type: z.literal('digest'), ...optionalStrings('username', 'password') }),
    z.looseObject({
      type: z.literal('ntlm'),
      ...optionalStrings('username', 'password', 'domain'),
    }),
    z.looseObject({
      type: z.literal('oauth1'),
      ...optionalStrings(
        'consumerKey',
        'consumerSecret',
        'accessToken',
        'accessTokenSecret',
        'signatureMethod',
        'realm',
        'nonce',
        'timestamp'
      ),
    }),
    z.looseObject({ type: z.literal('oauth2') }),
    z.looseObject({
      type: z.literal('awsv4'),
      ...optionalStrings(
        'accessKeyId',
        'secretAccessKey',
        'region',
        'service',
        'sessionToken',
        'profileName'
      ),
    }),
    z.looseObject({ type: z.literal('wsse'), ...optionalStrings('username', 'password') }),
  ]),
]);

const auth = z.preprocess((value) => (isBlank(value) ? 'inherit' : value), authBlock);

const httpRequestBody = z.looseObject({});
const requestBody = z.union([httpRequestBody, z.array(httpRequestBody), z.null(), z.literal('')]);

const httpRequestDetails = z.looseObject({
  method: z.string().optional(),
  url: scalarText,
  headers: listOf(httpHeader).optional(),
  params: listOf(httpParam).optional(),
  body: requestBody.optional(),
  auth: auth.optional(),
});

const httpRequest = z.looseObject({
  info: z.looseObject({
    type: z.literal('http'),
    name: z.string().min(1),
    description: description.optional(),
    seq: z.number().optional(),
    tags: listOf(z.string()).optional(),
  }),
  http: httpRequestDetails,
  runtime: mapOf(z.looseObject({})).optional(),
  settings: mapOf(z.looseObject({})).optional(),
  examples: listOf(z.unknown()).optional(),
  docs: z.string().optional(),
});

const grpcRequest = z.looseObject({
  info: z.looseObject({
    type: z.literal('grpc'),
    name: z.string().min(1),
    description: description.optional(),
    seq: z.number().optional(),
  }),
  grpc: z.looseObject({
    url: scalarText,
    // Restura's own key; the spec writes the full `/pkg.Service/Method` in `method`.
    service: z.string().optional(),
    method: z.string(),
    methodType: z
      .enum([
        'unary',
        // Restura's spellings, then the spec's.
        'serverStreaming',
        'clientStreaming',
        'bidirectional',
        'server-streaming',
        'client-streaming',
        'bidi-streaming',
      ])
      .optional(),
    message: z.union([z.string(), z.array(z.unknown())]).optional(),
    // metadata mirrors httpHeader so `enabled`/`description` survive the
    // roundtrip (a bare {name,value} schema silently stripped them).
    metadata: listOf(httpHeader).optional(),
    auth: auth.optional(),
  }),
  // Canonical OC models GrpcRequestRuntime; without this field the parser
  // stripped gRPC pre-request/test scripts before the importer could read them.
  runtime: mapOf(z.looseObject({})).optional(),
});

const graphqlRequest = z.looseObject({
  info: z.looseObject({
    type: z.literal('graphql'),
    name: z.string().min(1),
    description: description.optional(),
    seq: z.number().optional(),
    tags: listOf(z.string()).optional(),
  }),
  graphql: z.looseObject({
    // Spec GraphQLRequestDetails.method; Restura emits it only for GET (#885).
    method: z.string().optional(),
    url: scalarText,
    query: z.string().optional(),
    variables: z.string().optional(),
    // Spec home of the document: `{ query, variables }`, or titled variants of it.
    body: requestBody.optional(),
    headers: listOf(httpHeader).optional(),
    params: listOf(httpParam).optional(),
    auth: auth.optional(),
  }),
  // Same as gRPC: without these the parser stripped a GraphQL item's
  // pre-request/test scripts (`runtime.scripts`), settings and docs on load,
  // so a saved GraphQL request silently ran with no scripts.
  runtime: mapOf(z.looseObject({})).optional(),
  settings: mapOf(z.looseObject({})).optional(),
  docs: z.string().optional(),
});

const websocketMessage = z.looseObject({ type: z.string(), data: z.string() });

// Every spec WebSocketRequest field Restura reads or must keep in the verbatim
// `_oc` bag (#1209): a bare schema stripped messages, auth and docs on parse.
const websocketRequest = z.looseObject({
  info: z.looseObject({
    type: z.literal('websocket'),
    name: z.string().min(1),
    description: description.optional(),
    seq: z.number().optional(),
    tags: listOf(z.string()).optional(),
  }),
  websocket: z.looseObject({
    url: scalarText,
    headers: listOf(httpHeader).optional(),
    message: z
      .union([
        websocketMessage,
        z.array(
          z.looseObject({
            title: z.string(),
            selected: z.boolean().optional(),
            message: websocketMessage,
          })
        ),
      ])
      .optional(),
    auth: auth.optional(),
  }),
  runtime: mapOf(z.looseObject({})).optional(),
  settings: mapOf(z.looseObject({})).optional(),
  docs: z.string().optional(),
});

const folder: z.ZodType<unknown> = z.lazy(() =>
  z.looseObject({
    info: z.looseObject({
      name: z.string().min(1),
      description: description.optional(),
      // Sibling position; the directory writer stamps it (fs-writer.ts).
      seq: z.number().optional(),
    }),
    items: listOf(item).optional(),
    request: z.unknown().optional(),
    docs: description.optional(),
  })
);

const item: z.ZodType<unknown> = z.lazy(() =>
  z.union([httpRequest, grpcRequest, graphqlRequest, websocketRequest, folder])
);

export const openCollectionSchema = z.looseObject({
  opencollection: z.string(),
  info: info,
  config: mapOf(
    z.object({
      environments: listOf(environment).optional(),
      protobuf: z.unknown().optional(),
      proxy: z.unknown().optional(),
      clientCertificates: listOf(z.unknown()).optional(),
    })
  ).optional(),
  items: listOf(item).optional(),
  request: z.unknown().optional(),
  docs: description.optional(),
  bundled: z.boolean().optional(),
  extensions: mapOf(z.record(z.string(), z.unknown())).optional(),
});

export type OpenCollection = z.infer<typeof openCollectionSchema>;

/**
 * Reject a maliciously deep/large parsed document *before* handing it to the
 * recursive (`z.lazy`) collection schema. Zod validates the tree recursively,
 * so a deeply-nested import (thousands of folders deep) would overflow the
 * stack inside `safeParse` itself — earlier than any field bound can fire.
 *
 * This is an iterative (non-recursive) walk over the already-JSON-parsed plain
 * object, so it can't itself overflow. Shape-agnostic: it counts every nested
 * object/array level, so it works for both OpenCollection (`items`/`folders`)
 * and other importers (e.g. Hoppscotch `folders`). Throws on violation.
 */
export function assertBoundedDocument(
  root: unknown,
  opts: { maxDepth?: number; maxNodes?: number } = {}
): void {
  const maxDepth = opts.maxDepth ?? 100;
  const maxNodes = opts.maxNodes ?? 1_000_000;
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  let nodes = 0;
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { value, depth } = next;
    if (value === null || typeof value !== 'object') continue;
    if (depth > maxDepth) {
      throw new Error(`Document nesting exceeds the maximum depth of ${maxDepth}`);
    }
    if (++nodes > maxNodes) {
      throw new Error(`Document exceeds the maximum of ${maxNodes} nodes`);
    }
    const children = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
    for (const child of children) {
      if (child !== null && typeof child === 'object') {
        stack.push({ value: child, depth: depth + 1 });
      }
    }
  }
}
export const httpRequestSchema = httpRequest;
export const grpcRequestSchema = grpcRequest;
export const graphqlRequestSchema = graphqlRequest;
export const websocketRequestSchema = websocketRequest;
export const folderSchema = folder;
export const authSchema = auth;
export const environmentSchema = environment;
