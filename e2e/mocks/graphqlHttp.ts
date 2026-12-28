import {
  type DocumentNode,
  execute,
  GraphQLError,
  type GraphQLSchema,
  getOperationAST,
  parse,
  validate,
} from 'graphql';

/**
 * A GraphQL-over-HTTP server (https://http-spec.graphql.org/draft/) for both
 * the Node mock and the echo Worker, so it uses no Node API. Status codes and
 * media types follow the spec: a request error is a 4xx, a result with `data`
 * and `errors` is a 294, and a client that accepts only `application/json`
 * gets that media type on success.
 */
export interface GraphQLHttpRequest {
  method: string;
  url: URL;
  header: (name: string) => string | undefined;
  body: string;
}

export interface GraphQLHttpReply {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface GraphQLHttpOptions {
  schema: GraphQLSchema;
  rootValue?: unknown;
  contextValue?: (query: string, variables: Variables | undefined) => unknown;
  /** Answer an array of operations with an array of results (not in the spec, but common). */
  batching?: boolean;
  /** Longest query, in tokens. A longer one is a syntax error. */
  maxTokens?: number;
  /** A reason to refuse a valid document before it runs, or null. */
  refuseDocument?: (document: DocumentNode, sentChars: number) => string | null;
  /** Longest reply. Error messages repeat names from the query, so they count too. Not applied to a batch. */
  maxReplyChars?: number;
}

type Variables = Record<string, unknown>;

const RESPONSE_JSON = 'application/graphql-response+json';
const JSON_TYPE = 'application/json';

/** The media type to answer with, or null when the client accepts neither. */
export function negotiateMediaType(accept: string | undefined): string | null {
  if (!accept?.trim()) return RESPONSE_JSON;
  const ranges = new Map(
    accept.split(',').map((entry) => {
      const [range = '', ...params] = entry.split(';').map((part) => part.trim().toLowerCase());
      const q = params.find((param) => param.startsWith('q='))?.slice(2);
      return [range, q === undefined ? 1 : Number(q) || 0];
    })
  );
  const quality = (type: string) =>
    ranges.get(type) ?? ranges.get('application/*') ?? ranges.get('*/*') ?? 0;
  const modern = quality(RESPONSE_JSON);
  const legacy = quality(JSON_TYPE);
  if (modern === 0 && legacy === 0) return null;
  return modern >= legacy ? RESPONSE_JSON : JSON_TYPE;
}

interface Outcome {
  status: number;
  result: unknown;
}

const refuse = (status: number, message: string): Outcome => ({
  status,
  result: { errors: [{ message }] },
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

async function run(params: unknown, method: string, options: GraphQLHttpOptions): Promise<Outcome> {
  if (!isObject(params)) return refuse(422, 'The request must be a JSON object');
  const { query, variables, operationName, extensions } = params;
  if (typeof query !== 'string' || !query) return refuse(422, 'query field is required');
  if (variables != null && !isObject(variables)) return refuse(422, 'variables must be an object');
  if (extensions != null && !isObject(extensions)) {
    return refuse(422, 'extensions must be an object');
  }
  if (operationName != null && typeof operationName !== 'string') {
    return refuse(422, 'operationName must be a string');
  }

  let document: ReturnType<typeof parse>;
  try {
    document = parse(query, { maxTokens: options.maxTokens });
  } catch (err) {
    if (!(err instanceof GraphQLError)) throw err;
    return { status: 400, result: { errors: [err] } };
  }
  if (method === 'GET' && getOperationAST(document, operationName)?.operation === 'mutation') {
    return refuse(405, 'Mutations are not allowed over GET');
  }
  const errors = validate(options.schema, document);
  if (errors.length > 0) return { status: 422, result: { errors } };

  const variableValues = variables ?? undefined;
  // As long as they are in the reply, where JSON escapes them.
  const sentChars =
    JSON.stringify(query).length + JSON.stringify(JSON.stringify(variableValues ?? {})).length;
  const refusal = options.refuseDocument?.(document, sentChars);
  if (refusal) return refuse(422, refusal);
  const result = await execute({
    schema: options.schema,
    document,
    rootValue: options.rootValue,
    contextValue: options.contextValue?.(query, variableValues),
    variableValues,
    operationName: operationName ?? undefined,
  });
  // No `data` at all: the operation could not be chosen or a variable did not fit.
  if (result.data === undefined) return { status: 422, result };
  return { status: result.errors ? 294 : 200, result };
}

function paramsOf(request: GraphQLHttpRequest): { params: unknown } | { refused: Outcome } {
  if (request.method === 'GET') {
    const search = request.url.searchParams;
    const variables = search.get('variables');
    try {
      return {
        params: {
          query: search.get('query'),
          variables: variables ? JSON.parse(variables) : undefined,
          operationName: search.get('operationName') || undefined,
        },
      };
    } catch {
      return { refused: refuse(400, 'Invalid JSON in variables') };
    }
  }
  const type = request.header('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== JSON_TYPE) {
    return { refused: refuse(415, 'Content-Type must be application/json') };
  }
  try {
    return { params: JSON.parse(request.body) };
  } catch {
    return { refused: refuse(400, 'Invalid JSON body') };
  }
}

export async function answerGraphQL(
  request: GraphQLHttpRequest,
  options: GraphQLHttpOptions
): Promise<GraphQLHttpReply> {
  const mediaType = negotiateMediaType(request.header('accept'));
  const reply = ({ status, result }: Outcome): GraphQLHttpReply => {
    const body = JSON.stringify(result);
    if (options.maxReplyChars !== undefined && body.length > options.maxReplyChars) {
      return reply(refuse(422, 'The reply to this query would be too large'));
    }
    // 294 only means something next to the GraphQL media type; the legacy type gets a 200.
    const legacy = mediaType === JSON_TYPE && status < 300;
    return {
      status: legacy ? 200 : status,
      headers: {
        'content-type': `${legacy ? JSON_TYPE : RESPONSE_JSON}; charset=utf-8`,
        ...(status === 405 ? { allow: request.method === 'GET' ? 'POST' : 'GET, POST' } : {}),
      },
      body,
    };
  };

  if (request.method !== 'GET' && request.method !== 'POST') {
    return reply(refuse(405, 'Use GET or POST'));
  }
  if (mediaType === null) return reply(refuse(406, `Accept ${RESPONSE_JSON} or ${JSON_TYPE}`));
  const read = paramsOf(request);
  if ('refused' in read) return reply(read.refused);
  if (options.batching && Array.isArray(read.params)) {
    const outcomes = await Promise.all(read.params.map((one) => run(one, request.method, options)));
    return {
      status: 200,
      headers: { 'content-type': `${JSON_TYPE}; charset=utf-8` },
      body: JSON.stringify(outcomes.map((outcome) => outcome.result)),
    };
  }
  return reply(await run(read.params, request.method, options));
}
